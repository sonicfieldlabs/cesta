/**
 * The TensorFlow.js side of BirdNET 2.4: the custom spectrogram layer the model is built with,
 * the STFT kernel it calls (WebGL and CPU), and loading the model from verified bytes.
 *
 * TensorFlow.js is imported lazily: nothing here is loaded until an analysis runs.
 *
 * The layer and the WebGL kernel follow the MIT-licensed worker in birdnet-team/real-time-pwa
 * (pinned in `birdnetManifest.ts`). The CPU kernel computes the same values: the real part of
 * the FFT of each frame under a periodic Hann window, without end padding, which is what the
 * Python layer's `tf.signal.stft` followed by a cast to float32 keeps.
 */
import type * as TfModule from '@tensorflow/tfjs'

export type Tf = typeof TfModule
type Tensor = TfModule.Tensor
type TensorInfo = { dataId: object; shape: number[]; dtype: string }

export const STFT_KERNEL = 'STFT'

/** Frames in a signal of `size` samples, as `tf.signal.stft` without end padding counts them. */
export function stftFrameCount(size: number, frameLength: number, frameStep: number): number {
  return Math.max(0, Math.floor((size - frameLength) / frameStep) + 1)
}

interface FftPlan {
  size: number
  reversed: Uint32Array
  cos: Float64Array
  sin: Float64Array
  hann: Float64Array
}

const fftPlans = new Map<number, FftPlan>()

function fftPlan(size: number): FftPlan {
  const cached = fftPlans.get(size)
  if (cached) return cached
  if (size < 2 || (size & (size - 1)) !== 0) {
    throw new Error(`STFT frame length must be a power of two, received ${size}.`)
  }
  const bits = Math.log2(size)
  const reversed = new Uint32Array(size)
  for (let index = 0; index < size; index += 1) {
    let value = 0
    for (let bit = 0; bit < bits; bit += 1) if (index & (1 << bit)) value |= 1 << (bits - 1 - bit)
    reversed[index] = value
  }
  const cos = new Float64Array(size / 2)
  const sin = new Float64Array(size / 2)
  for (let k = 0; k < size / 2; k += 1) {
    cos[k] = Math.cos((2 * Math.PI * k) / size)
    sin[k] = -Math.sin((2 * Math.PI * k) / size)
  }
  const hann = new Float64Array(size)
  for (let n = 0; n < size; n += 1) hann[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / size)
  const plan = { size, reversed, cos, sin, hann }
  fftPlans.set(size, plan)
  return plan
}

/**
 * Real part of the short-time Fourier transform: `[frames, frameLength / 2 + 1]`, periodic Hann
 * window, no end padding. Plain JavaScript, used by the CPU kernel and by tests.
 */
export function stftRealPart(
  signal: ArrayLike<number>,
  frameLength: number,
  frameStep: number,
): Float32Array {
  const plan = fftPlan(frameLength)
  const frames = stftFrameCount(signal.length, frameLength, frameStep)
  const bins = frameLength / 2 + 1
  const out = new Float32Array(frames * bins)
  const re = new Float64Array(frameLength)
  const im = new Float64Array(frameLength)
  for (let frame = 0; frame < frames; frame += 1) {
    const offset = frame * frameStep
    for (let n = 0; n < frameLength; n += 1) {
      re[plan.reversed[n]!] = signal[offset + n]! * plan.hann[n]!
    }
    im.fill(0)
    for (let half = 1; half < frameLength; half *= 2) {
      const stride = frameLength / (half * 2)
      for (let start = 0; start < frameLength; start += half * 2) {
        for (let k = 0; k < half; k += 1) {
          const wr = plan.cos[k * stride]!
          const wi = plan.sin[k * stride]!
          const even = start + k
          const odd = even + half
          const tr = re[odd]! * wr - im[odd]! * wi
          const ti = re[odd]! * wi + im[odd]! * wr
          re[odd] = re[even]! - tr
          im[odd] = im[even]! - ti
          re[even] = re[even]! + tr
          im[even] = im[even]! + ti
        }
      }
    }
    for (let bin = 0; bin < bins; bin += 1) out[frame * bins + bin] = re[bin]!
  }
  return out
}

interface CpuBackendLike {
  readSync(dataId: object): ArrayLike<number>
  makeTensorInfo(shape: number[], dtype: string, values: Float32Array): TensorInfo
}

interface WebglBackendLike {
  runWebGLProgram(
    program: { variableNames: string[]; outputShape: number[]; userCode: string },
    inputs: TensorInfo[],
    dtype: string,
  ): TensorInfo
  disposeIntermediateTensorInfo(info: TensorInfo): void
}

function stftAttrs(attrs: Record<string, unknown> | undefined): {
  frameLength: number
  frameStep: number
} {
  const frameLength = Number(attrs?.frameLength)
  const frameStep = Number(attrs?.frameStep)
  if (!Number.isInteger(frameLength) || !Number.isInteger(frameStep) || frameStep < 1) {
    throw new Error('STFT needs integer frameLength and frameStep attributes.')
  }
  return { frameLength, frameStep }
}

function cpuStft({
  inputs,
  backend,
  attrs,
}: {
  inputs: Record<string, TensorInfo>
  backend: unknown
  attrs?: Record<string, unknown>
}): TensorInfo {
  const { frameLength, frameStep } = stftAttrs(attrs)
  const cpu = backend as CpuBackendLike
  const signal = inputs.signal!
  const values = cpu.readSync(signal.dataId)
  const out = stftRealPart(values, frameLength, frameStep)
  const frames = stftFrameCount(values.length, frameLength, frameStep)
  return cpu.makeTensorInfo([frames, frameLength / 2 + 1], 'float32', out)
}

function webglStft({
  inputs,
  backend,
  attrs,
}: {
  inputs: Record<string, TensorInfo>
  backend: unknown
  attrs?: Record<string, unknown>
}): TensorInfo {
  const { frameLength, frameStep } = stftAttrs(attrs)
  const gl = backend as WebglBackendLike
  const signal = inputs.signal!
  const size = signal.shape.reduce((product, dim) => product * dim, 1)
  const innerDim = frameLength / 2
  const bits = Math.log2(innerDim)
  const batch = stftFrameCount(size, frameLength, frameStep)
  let current = gl.runWebGLProgram(
    {
      variableNames: ['x'],
      outputShape: [batch, frameLength],
      userCode: `void main(){
        ivec2 c=getOutputCoords();
        int p=c[1]%${innerDim};
        int k=0;
        for(int i=0;i<${bits};++i){
          if((p & (1<<i))!=0){ k|=(1<<(${bits - 1}-i)); }
        }
        int i=2*k;
        if(c[1]>=${innerDim}){ i=2*(k%${innerDim})+1; }
        int q=c[0]*${frameLength}+i;
        float val=getX((q/${frameLength})*${frameStep}+ q % ${frameLength});
        float cosArg=${(2.0 * Math.PI) / frameLength}*float(q);
        float mul=0.5-0.5*cos(cosArg);
        setOutput(val*mul);
      }`,
    },
    [signal],
    'float32',
  )
  for (let len = 1; len < innerDim; len *= 2) {
    const previous = current
    current = gl.runWebGLProgram(
      {
        variableNames: ['x'],
        outputShape: [batch, innerDim * 2],
        userCode: `void main(){
          ivec2 c=getOutputCoords();
          int b=c[0]; int i=c[1]; int k=i%${innerDim};
          int isHigh=(k%${len * 2})/${len};
          int highSign=(1 - isHigh*2);
          int baseIndex=k - isHigh*${len};
          float t=${Math.PI / len}*float(k%${len});
          float a=cos(t); float bsin=sin(-t);
          float oddK_re=getX(b, baseIndex+${len});
          float oddK_im=getX(b, baseIndex+${len + innerDim});
          if(i<${innerDim}){
            float evenK_re=getX(b, baseIndex);
            setOutput(evenK_re + (oddK_re*a - oddK_im*bsin)*float(highSign));
          } else {
            float evenK_im=getX(b, baseIndex+${innerDim});
            setOutput(evenK_im + (oddK_re*bsin + oddK_im*a)*float(highSign));
          }
        }`,
      },
      [previous],
      'float32',
    )
    gl.disposeIntermediateTensorInfo(previous)
  }
  const real = gl.runWebGLProgram(
    {
      variableNames: ['x'],
      outputShape: [batch, innerDim + 1],
      userCode: `void main(){
        ivec2 c=getOutputCoords();
        int b=c[0]; int i=c[1];
        int zI=i%${innerDim}; int conjI=(${innerDim}-i)%${innerDim};
        float Zk0=getX(b,zI); float Zk1=getX(b,zI+${innerDim});
        float Zk_conj0=getX(b,conjI); float Zk_conj1=-getX(b,conjI+${innerDim});
        float t=${-2.0 * Math.PI}*float(i)/float(${innerDim * 2});
        float diff0=Zk0 - Zk_conj0; float diff1=Zk1 - Zk_conj1;
        setOutput((Zk0+Zk_conj0 + cos(t)*diff1 + sin(t)*diff0)*0.5);
      }`,
    },
    [current],
    'float32',
  )
  gl.disposeIntermediateTensorInfo(current)
  return real
}

interface MelSpecConfig {
  name?: string
  trainable?: boolean
  dtype?: string
  sampleRate: number
  specShape: [number, number]
  frameStep: number
  frameLength: number
  melFilterbank: number[][]
}

const registered = new WeakSet<object>()

/** Registers the BirdNET layer class and the STFT kernels once per TensorFlow.js instance. */
export function registerBirdnetOps(tf: Tf): void {
  if (registered.has(tf)) return
  registered.add(tf)
  if (!tf.getKernel(STFT_KERNEL, 'cpu')) {
    tf.registerKernel({ kernelName: STFT_KERNEL, backendName: 'cpu', kernelFunc: cpuStft as never })
  }
  if (!tf.getKernel(STFT_KERNEL, 'webgl')) {
    tf.registerKernel({
      kernelName: STFT_KERNEL,
      backendName: 'webgl',
      kernelFunc: webglStft as never,
    })
  }

  class MelSpecLayerSimple extends tf.layers.Layer {
    static className = 'MelSpecLayerSimple'
    private readonly specShape: [number, number]
    private readonly frameStep: number
    private readonly frameLength: number
    private readonly melFilterbank: Tensor
    private magScale: TfModule.LayerVariable | null = null

    constructor(config: MelSpecConfig) {
      super(config as never)
      this.specShape = config.specShape
      this.frameStep = config.frameStep
      this.frameLength = config.frameLength
      this.melFilterbank = tf.tensor2d(config.melFilterbank)
    }

    override build(): void {
      this.magScale = this.addWeight(
        'magnitude_scaling',
        [],
        'float32',
        tf.initializers.constant({ value: 1.23 }),
      )
      this.built = true
    }

    override computeOutputShape(inputShape: TfModule.Shape | TfModule.Shape[]): TfModule.Shape {
      const shape = (Array.isArray(inputShape[0]) ? inputShape[0] : inputShape) as TfModule.Shape
      return [shape[0] ?? null, this.specShape[0], this.specShape[1], 1]
    }

    override call(inputs: Tensor | Tensor[]): Tensor {
      return tf.tidy(() => {
        const x = Array.isArray(inputs) ? inputs[0]! : inputs
        const scale = this.magScale!.read()
        const exponent = tf.div(1.0, tf.add(1.0, tf.exp(scale)))
        const items = tf.split(x, x.shape[0]!).map((row) => {
          let spec: Tensor = row.squeeze([0])
          spec = tf.sub(spec, tf.min(spec, -1, true))
          spec = tf.div(spec, tf.add(tf.max(spec, -1, true), 1e-6))
          spec = tf.mul(tf.sub(spec, 0.5), 2.0)
          spec = tf
            .engine()
            .runKernel(
              STFT_KERNEL,
              { signal: spec },
              { frameLength: this.frameLength, frameStep: this.frameStep },
            ) as Tensor
          spec = tf.pow(tf.matMul(spec as TfModule.Tensor2D, this.melFilterbank), 2.0)
          spec = tf.pow(spec, exponent)
          spec = tf.reverse(spec, -1)
          return tf.expandDims(tf.transpose(spec), -1)
        })
        return tf.stack(items)
      })
    }

    override getConfig(): TfModule.serialization.ConfigDict {
      return {
        ...super.getConfig(),
        specShape: this.specShape,
        frameStep: this.frameStep,
        frameLength: this.frameLength,
      }
    }
  }

  tf.serialization.registerClass(MelSpecLayerSimple)
}

/** Reads one file of a model directory (`model.json`, its shards) as bytes. */
export type BirdnetFileReader = (relativePath: string) => Promise<ArrayBuffer>

interface ModelJson {
  format?: string
  generatedBy?: string
  convertedBy?: string
  modelTopology: object
  signature?: object
  weightsManifest: Array<{ paths: string[]; weights: TfModule.io.WeightsManifestEntry[] }>
}

/**
 * An IOHandler that loads a TensorFlow.js model from `directory` through `read`, so the same
 * code loads from the verified cache in the app and from disk in the evidence run.
 */
export function birdnetModelHandler(
  read: BirdnetFileReader,
  directory = '',
): TfModule.io.IOHandler {
  return {
    load: async () => {
      const json = JSON.parse(
        new TextDecoder().decode(await read(`${directory}model.json`)),
      ) as ModelJson
      const weightSpecs: TfModule.io.WeightsManifestEntry[] = []
      const shards: ArrayBuffer[] = []
      for (const group of json.weightsManifest) {
        weightSpecs.push(...group.weights)
        for (const path of group.paths) shards.push(await read(`${directory}${path}`))
      }
      const total = shards.reduce((sum, shard) => sum + shard.byteLength, 0)
      const weightData = new Uint8Array(total)
      let offset = 0
      for (const shard of shards) {
        weightData.set(new Uint8Array(shard), offset)
        offset += shard.byteLength
      }
      return {
        modelTopology: json.modelTopology,
        weightSpecs,
        weightData: weightData.buffer,
        ...(json.format ? { format: json.format } : {}),
        ...(json.generatedBy ? { generatedBy: json.generatedBy } : {}),
        ...(json.convertedBy ? { convertedBy: json.convertedBy } : {}),
        ...(json.signature ? { signature: json.signature } : {}),
      }
    },
  }
}

/** Loads TensorFlow.js on first use and registers the BirdNET operations on it. */
export async function loadTensorflow(): Promise<Tf> {
  const tf = await import('@tensorflow/tfjs')
  registerBirdnetOps(tf)
  return tf
}

/** WebGL where the runtime offers it, otherwise the CPU backend. Returns the backend in use. */
export async function selectBirdnetBackend(tf: Tf, preferred: 'webgl' | 'cpu' = 'webgl') {
  if (preferred === 'webgl') {
    try {
      if (await tf.setBackend('webgl')) {
        await tf.ready()
        return tf.getBackend()
      }
    } catch {
      // Fall through to the CPU backend.
    }
  }
  await tf.setBackend('cpu')
  await tf.ready()
  return tf.getBackend()
}
