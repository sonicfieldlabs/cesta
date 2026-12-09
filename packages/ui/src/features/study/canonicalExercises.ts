import type { ListeningExercise } from './studyTypes.js'

/**
 * Canonical listening exercises synthesized strictly from published foundational
 * literature in acoustic ecology, Deep Listening, phenomenology, acoulogy, and
 * critical/situated sound studies. Every exercise carries a complete
 * bibliographic citation and bilingual EN/ES pedagogical synthesis.
 */
export const CANONICAL_EXERCISES: readonly ListeningExercise[] = [
  {
    id: 'schafer-sound-list',
    origin: 'canonical',
    category: 'soundscape',
    setting: 'anywhere',
    durationMinutes: 10,
    title: {
      en: 'Sound List & Polysemous Classification',
      es: 'Lista de sonidos y clasificación polisémica',
    },
    subtitle: {
      en: 'Inventory everything audible and reclassify it across multiple lenses',
      es: 'Inventaria todo lo audible y reclasifícalo desde múltiples criterios',
    },
    summary: {
      en: 'From Exercises 1–3 of A Sound Education: write down every sound heard in a brief sitting, then classify each entry by origin (nature, human, technological), temporal behavior (continuous, repetitive, unique), and spatial distance to reveal that sounds never stay locked inside a single category.',
      es: 'De los ejercicios 1–3 de A Sound Education: anota cada sonido oído durante unos minutos y clasifícalo por origen (naturaleza, humano, tecnológico), comportamiento temporal (continuo, repetitivo, único) y distancia espacial para descubrir que ningún sonido queda preso en una sola categoría.',
    },
    steps: [
      {
        en: 'Sit quietly for five minutes and list every sound you hear without judging or filtering.',
        es: 'Siéntate en silencio durante cinco minutos y anota todos los sonidos que oigas sin juzgar ni filtrar.',
      },
      {
        en: 'Tag each sound as Nature (N), Human (H), or Technological (T), and mark sounds you produced yourself.',
        es: 'Marca cada sonido como Naturaleza (N), Humano (H) o Tecnológico (T), y señala los sonidos producidos por ti.',
      },
      {
        en: 'Mark temporal behavior: Continuous (C), Repetitive (R), or Unique (U). Notice any continuous keynote you overlooked at first.',
        es: 'Señala su comportamiento temporal: Continuo (C), Repetitivo (R) o Único (U). Observa qué sonido continuo pasó inadvertido al principio.',
      },
      {
        en: 'Arrange the sounds spatially from closest (center) to farthest (perimeter) and compare loud vs. soft.',
        es: 'Ordena los sonidos espacialmente desde los más cercanos (centro) hasta los más lejanos (perímetro) y contrasta fuerte frente a suave.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Which origin category predominated, and which continuous sound was easiest to ignore?',
        es: '¿Qué categoría de origen predominó y qué sonido continuo resultó más fácil de ignorar?',
      },
      {
        en: 'How did a sound shift meaning when reclassified from origin to temporal pattern or distance?',
        es: '¿Cómo cambió el sentido de un sonido al reclasificarlo por patrón temporal o distancia?',
      },
    ],
    author: 'R. Murray Schafer',
    workTitle: 'A Sound Education: 100 Exercises in Listening and Sound-Making',
    year: 1992,
    citation:
      'Schafer, R. M. (1992). A Sound Education: 100 Exercises in Listening and Sound-Making (Exercises 1–3, pp. 15–17). Arcana Editions.',
    relatedLexiconIds: ['soundscape', 'keynote-signal-soundmark', 'auditory-field'],
    tags: ['schafer', 'soundscape', 'ear-cleaning', 'inventory'],
  },
  {
    id: 'schafer-acoustic-horizon',
    origin: 'canonical',
    category: 'soundscape',
    setting: 'outdoors',
    durationMinutes: 10,
    title: {
      en: 'Acoustic Horizon & Distance Contrast',
      es: 'Horizonte acústico y contraste de distancias',
    },
    subtitle: {
      en: 'Measure how far your ear reaches in dense vs. open environments',
      es: 'Mide hasta dónde alcanza el oído en entornos densos frente a abiertos',
    },
    summary: {
      en: 'Adapted from Exercise 6 of A Sound Education: stand still with closed eyes and search for the single most distant audible sound, estimating how urban density shrinks the acoustic horizon compared with open terrain.',
      es: 'Adaptado del ejercicio 6 de A Sound Education: permanece inmóvil con los ojos cerrados buscando el sonido audible más lejano, observando cómo la densidad urbana encoge el horizonte acústico frente a espacios abiertos.',
    },
    steps: [
      {
        en: 'Stand quietly outdoors with eyes closed for two minutes, noticing nearby moving sounds first.',
        es: 'Permanece inmóvil al aire libre con los ojos cerrados durante dos minutos, notando primero los sonidos cercanos en movimiento.',
      },
      {
        en: 'Deliberately listen past the foreground to identify the single most distant sound you can detect.',
        es: 'Escucha deliberadamente más allá del primer plano para identificar el sonido más lejano que logres percibir.',
      },
      {
        en: 'Estimate its distance and direction, and note what masks or interrupts it.',
        es: 'Estima su distancia y dirección, y anota qué lo enmascara o interrumpe.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'What was the farthest sound you heard, and what formed the masking ceiling in front of it?',
        es: '¿Cuál fue el sonido más lejano que escuchaste y qué formó el techo de enmascaramiento frente a él?',
      },
    ],
    author: 'R. Murray Schafer',
    workTitle: 'A Sound Education: 100 Exercises in Listening and Sound-Making',
    year: 1992,
    citation:
      'Schafer, R. M. (1992). A Sound Education (Exercise 6, pp. 22–23). Arcana Editions; cf. Schafer, R. M. (1994 [1977]). The Soundscape. Destiny Books.',
    relatedLexiconIds: ['soundscape', 'auditory-field', 'sonic-effect'],
    tags: ['schafer', 'horizon', 'distance', 'masking'],
  },
  {
    id: 'schafer-acoustic-shadows',
    origin: 'canonical',
    category: 'soundscape',
    setting: 'indoors',
    durationMinutes: 8,
    title: {
      en: 'Acoustic Shadows & Moving Sources',
      es: 'Sombras acústicas y fuentes en movimiento',
    },
    subtitle: {
      en: 'Hear how bodies, walls, and obstacles filter timbre as sources move',
      es: 'Escucha cómo cuerpos, muros y obstáculos filtran el timbre al moverse una fuente',
    },
    summary: {
      en: 'From Exercises 4–5 of A Sound Education: track stationary, moving, and self-moved sounds with eyes closed to perceive acoustic shadows cast by walls, furniture, doorways, and body orientation.',
      es: 'De los ejercicios 4–5 de A Sound Education: sigue sonidos estacionarios, en movimiento y movidos por ti con los ojos cerrados para percibir las sombras acústicas proyectadas por muros, muebles, puertas y orientación corporal.',
    },
    steps: [
      {
        en: 'Choose a continuous ambient source (or a partner speaking while walking slowly across the room).',
        es: 'Elige una fuente ambiental continua (o una persona que hable mientras camina despacio por la sala).',
      },
      {
        en: 'Close your eyes and notice how high frequencies dim when an obstacle or body turns between you and the source.',
        es: 'Cierra los ojos y nota cómo se atenúan los agudos cuando un obstáculo o giro corporal se interpone entre la fuente y tú.',
      },
      {
        en: 'Move slowly past a doorway, corner, or pillar and record the spectral shift in your own notes.',
        es: 'Desplázate despacio por una puerta, esquina o columna y registra el cambio espectral en tus notas.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Which frequencies disappeared first inside an acoustic shadow, and which wrapped around the obstacle?',
        es: '¿Qué frecuencias desaparecieron primero en una sombra acústica y cuáles rodearon el obstáculo?',
      },
    ],
    author: 'R. Murray Schafer',
    workTitle: 'A Sound Education: 100 Exercises in Listening and Sound-Making',
    year: 1992,
    citation:
      'Schafer, R. M. (1992). A Sound Education (Exercises 4–5, pp. 18–21). Arcana Editions.',
    relatedLexiconIds: ['sonic-effect', 'auditory-field'],
    tags: ['schafer', 'spatial', 'diffraction', 'shadow'],
  },
  {
    id: 'oliveros-native-walk',
    origin: 'canonical',
    category: 'deep_listening',
    setting: 'outdoors',
    durationMinutes: 15,
    title: {
      en: 'Native — Walking Until Your Feet Become Ears',
      es: 'Native — Caminar hasta que las plantas sean oídos',
    },
    subtitle: {
      en: 'Embodied silent locomotion and tactile-auditory attention',
      es: 'Locomoción silenciosa encarnada y atención táctil-auditiva',
    },
    summary: {
      en: 'Sonic Meditation V by Pauline Oliveros: walk slowly and silently—traditionally at night—attending to the smallest contact sounds of footfall and terrain until attention expands across the whole body.',
      es: 'Meditación Sonora V de Pauline Oliveros: camina despacio y en silencio —tradicionalmente de noche— atendiendo a los sonidos mínimos del paso y el terreno hasta expandir la atención por todo el cuerpo.',
    },
    steps: [
      {
        en: 'Choose a safe outdoor path at dusk, night, or a quiet hour. Begin by observing your own breath.',
        es: 'Elige un recorrido exterior seguro al anochecer o en una hora tranquila. Comienza observando tu respiración.',
      },
      {
        en: 'Walk as silently as possible, rolling each step slowly so the soles of your feet sense texture, grit, moisture, and vibration.',
        es: 'Camina tan silenciosamente como puedas, apoyando cada paso despacio para sentir textura, gravilla, humedad y vibración.',
      },
      {
        en: 'Keep both focal attention (your footsteps) and global attention (the entire surrounding field) open simultaneously.',
        es: 'Mantén abiertas a la vez la atención focal (tus pasos) y la atención global (todo el campo sonoro circundante).',
      },
    ],
    reflectionPrompts: [
      {
        en: 'How did slowing your footsteps alter what became audible in the surrounding environment?',
        es: '¿Cómo alteró el ralentizar tus pasos lo que se volvió audible en el entorno?',
      },
    ],
    author: 'Pauline Oliveros',
    workTitle: 'Sonic Meditations',
    year: 1974,
    citation:
      'Oliveros, P. (1974). Sonic Meditations (Meditation V: Native). Smith Publications; cf. Oliveros, P. (2005). Deep Listening: A Composer’s Sound Practice. iUniverse.',
    relatedLexiconIds: ['deep-listening', 'soundwalk', 'auditory-field'],
    tags: ['oliveros', 'deep-listening', 'embodiment', 'walking'],
  },
  {
    id: 'oliveros-environmental-dialogue',
    origin: 'canonical',
    category: 'deep_listening',
    setting: 'anywhere',
    durationMinutes: 12,
    title: {
      en: 'Environmental Dialogue',
      es: 'Diálogo ambiental',
    },
    subtitle: {
      en: 'Reinforce—without imitating—the pitches and resonances of a place',
      es: 'Reforzar —sin imitar— las alturas y resonancias de un lugar',
    },
    summary: {
      en: 'Sonic Meditation VIII by Pauline Oliveros: observe your breathing, listen for ambient pitches or resonances, and gently reinforce them vocally, instrumentally, or mentally—backing off whenever you mask the source.',
      es: 'Meditación Sonora VIII de Pauline Oliveros: observa tu respiración, detecta alturas o resonancias del entorno y refuérzalas suavemente con la voz, un instrumento o mentalmente, bajando la intensidad si llegas a cubrir la fuente.',
    },
    steps: [
      {
        en: 'Find a comfortable spot indoors or outdoors and observe your breath cycle for two minutes.',
        es: 'Encuentra un lugar cómodo en interior o exterior y observa tu ciclo respiratorio durante dos minutos.',
      },
      {
        en: 'Notice a resonant pitch in the environment (hum, wind through wire, bird tone, room mode).',
        es: 'Detecta una altura resonante del entorno (zumbido, viento, canto, resonancia de la sala).',
      },
      {
        en: 'Gently sustain or reinforce that pitch (vocally or mentally) without drowning out the source; if it fades, wait silently for the next.',
        es: 'Sostén o refuerza suavemente esa altura (con la voz o mentalmente) sin tapar la fuente; si se apaga, espera en silencio la siguiente.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'What changed in your perception of the source when you reinforced it rather than imitating or documenting it?',
        es: '¿Qué cambió en tu percepción de la fuente al reforzarla en lugar de imitarla o solo documentarla?',
      },
    ],
    author: 'Pauline Oliveros',
    workTitle: 'Sonic Meditations',
    year: 1974,
    citation:
      'Oliveros, P. (1974). Sonic Meditations (Meditation VIII: Environmental Dialogue). Smith Publications.',
    relatedLexiconIds: ['deep-listening', 'acoustemology'],
    tags: ['oliveros', 'resonance', 'dialogue', 'deep-listening'],
  },
  {
    id: 'oliveros-recognition',
    origin: 'canonical',
    category: 'deep_listening',
    setting: 'anywhere',
    durationMinutes: 10,
    title: {
      en: 'ReCognition — Listen Until You No Longer Recognize It',
      es: 'ReCognition — Escucha hasta dejar de reconocerlo',
    },
    subtitle: {
      en: 'Stay with one familiar sound past habitual labeling',
      es: 'Permanece con un sonido cotidiano más allá del etiquetado automático',
    },
    summary: {
      en: 'Sonic Meditation XVIII by Pauline Oliveros: a single-line score—"Listen to a sound until you no longer recognize it"—that suspends automatic semantic naming and reveals micro-variations in texture and rhythm.',
      es: 'Meditación Sonora XVIII de Pauline Oliveros: una partitura de una línea —«Escucha un sonido hasta que ya no lo reconozcas»— que suspende el etiquetado automático y revela microvariaciones de textura y ritmo.',
    },
    steps: [
      {
        en: 'Select one steady or repeating sound (fan, refrigerator, water tap, recorded loop, or insect chorus).',
        es: 'Elige un sonido constante o repetitivo (ventilador, refrigerador, grifo, bucle grabado o coro de insectos).',
      },
      {
        en: 'Notice the instant your mind names the object, then keep listening beneath that label for 5–10 minutes.',
        es: 'Nota el instante en que tu mente nombra el objeto y continúa escuchando debajo de esa etiqueta durante 5–10 minutos.',
      },
      {
        en: 'Describe only shifting spectral grains, pulses, harmonics, or spatial fluctuations without naming the object.',
        es: 'Describe únicamente granos espectrales, pulsos, armónicos o fluctuaciones espaciales sin nombrar el objeto.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'At what point did the familiar name loosen, and what acoustic details emerged afterward?',
        es: '¿En qué momento se aflojó el nombre habitual y qué detalles acústicos emergieron después?',
      },
    ],
    author: 'Pauline Oliveros',
    workTitle: 'Sonic Meditations',
    year: 1974,
    citation:
      'Oliveros, P. (1974). Sonic Meditations (Meditation XVIII: ReCognition). Smith Publications.',
    relatedLexiconIds: ['deep-listening', 'reduced-listening', 'auditum'],
    tags: ['oliveros', 'attention', 'defamiliarization'],
  },
  {
    id: 'oliveros-internal-external',
    origin: 'canonical',
    category: 'deep_listening',
    setting: 'indoors',
    durationMinutes: 10,
    title: {
      en: 'Internal & External Sound Threshold',
      es: 'Umbral entre sonidos internos y externos',
    },
    subtitle: {
      en: 'Move smoothly between environmental acoustics and bodily sound',
      es: 'Transita suavemente entre la acústica ambiental y el sonido corporal',
    },
    summary: {
      en: 'Adapted from Sonic Meditation XIX by Pauline Oliveros: settle eyes and breathing, open awareness to all external sounds, gradually occlude the ears to attend to internal bodily sounds, then slowly reopen to include both fields.',
      es: 'Adaptado de la Meditación Sonora XIX de Pauline Oliveros: relaja mirada y respiración, ábrete a todos los sonidos externos, cubre gradualmente los oídos para escuchar los sonidos internos del cuerpo y reabre lentamente integrando ambos campos.',
    },
    steps: [
      {
        en: 'Sit or lie comfortably, close your eyes slowly, and establish contact with every external sound in the room.',
        es: 'Siéntate o recuéstate cómodamente, cierra los ojos despacio y toma contacto con todos los sonidos externos de la sala.',
      },
      {
        en: 'Gently cover your ears with your palms to attenuate the room and listen to breath, pulse, swallowing, and bone resonance.',
        es: 'Cubre suavemente tus oídos con las palmas para atenuar la sala y escucha respiración, pulso, deglución y resonancia ósea.',
      },
      {
        en: 'Slowly uncover your ears while trying to keep internal and external sounds present together.',
        es: 'Descubre lentamente los oídos procurando mantener presentes a la vez los sonidos internos y externos.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Where does the boundary between your listening body and the room’s soundscape sit?',
        es: '¿Dónde se sitúa el límite entre tu cuerpo que escucha y el paisaje sonoro de la sala?',
      },
    ],
    author: 'Pauline Oliveros',
    workTitle: 'Sonic Meditations',
    year: 1974,
    citation: 'Oliveros, P. (1974). Sonic Meditations (Meditation XIX). Smith Publications.',
    relatedLexiconIds: ['deep-listening', 'auditory-field', 'apparatus'],
    tags: ['oliveros', 'body', 'threshold'],
  },
  {
    id: 'westerkamp-soundwalk',
    origin: 'canonical',
    category: 'field_practice',
    setting: 'outdoors',
    durationMinutes: 20,
    title: {
      en: 'Structured Soundwalk & Method Documentation',
      es: 'Caminata sonora estructurada y documentación de método',
    },
    subtitle: {
      en: 'Walk in silence to read place, thresholds, and acoustic transitions',
      es: 'Camina en silencio para leer lugar, umbrales y transiciones acústicas',
    },
    summary: {
      en: 'Grounded in Hildegard Westerkamp’s soundwalking methodology and World Soundscape Project fieldwork: follow a planned route in silence, listening first to your own body, then nearby surfaces, then the wider territory—documenting route, weather, pace, and transitions.',
      es: 'Fundamentado en la metodología de soundwalking de Hildegard Westerkamp y el World Soundscape Project: recorre una ruta en silencio escuchando primero tu cuerpo, luego las superficies cercanas y después el territorio amplio, documentando ruta, clima, ritmo y transiciones.',
    },
    steps: [
      {
        en: 'Define a 15–20 minute route crossing at least two distinct acoustic zones (e.g., street to courtyard or trail to water).',
        es: 'Define una ruta de 15–20 minutos que cruce al menos dos zonas acústicas distintas (calle a patio o sendero a agua).',
      },
      {
        en: 'Walk without speaking. Begin by listening to your breath and footsteps, then widen outward in concentric rings.',
        es: 'Camina sin hablar. Empieza escuchando tu respiración y pasos, y luego amplía hacia afuera en anillos concéntricos.',
      },
      {
        en: 'Pause at two acoustic thresholds where the soundscape abruptly opens or closes.',
        es: 'Detente en dos umbrales acústicos donde el paisaje sonoro se abra o se cierre bruscamente.',
      },
      {
        en: 'Immediately afterward, document time, weather, route, and acoustic transitions before comparing notes with others.',
        es: 'Justo al terminar, documenta hora, clima, ruta y transiciones acústicas antes de conversar con otras personas.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Where were the sharpest acoustic thresholds along the walk, and what architectural or ecological features produced them?',
        es: '¿Dónde estuvieron los umbrales acústicos más marcados y qué rasgos arquitectónicos o ecológicos los produjeron?',
      },
    ],
    author: 'Hildegard Westerkamp',
    workTitle: 'Soundwalking',
    year: 1974,
    citation:
      'Westerkamp, H. (1974). Soundwalking. Sound Heritage, 3(4), 18–27; cf. Schafer, R. M. (1994). The Soundscape. Destiny Books.',
    relatedLexiconIds: ['soundwalk', 'soundscape', 'keynote-signal-soundmark'],
    tags: ['westerkamp', 'soundwalk', 'route', 'thresholds'],
  },
  {
    id: 'chion-three-listening-modes',
    origin: 'canonical',
    category: 'phenomenology',
    setting: 'recorded_audio',
    durationMinutes: 12,
    title: {
      en: 'Three Listening Modes: Causal, Semantic, Reduced',
      es: 'Tres modos de escucha: causal, semántica y reducida',
    },
    subtitle: {
      en: 'Re-listen to one 20-second recording three times under distinct intentions',
      es: 'Vuelve a escuchar un fragmento de 20 segundos tres veces con intenciones distintas',
    },
    summary: {
      en: 'From Michel Chion’s Audio-Vision and Sound: An Acoulogical Treatise (building on Pierre Schaeffer): replay one short recorded fragment in three separate passes—first identifying causes, second decoding signs/meanings, third bracketing source and effect to describe morphological traits alone.',
      es: 'De Audio-Vision y Sound: An Acoulogical Treatise de Michel Chion (a partir de Pierre Schaeffer): reproduce un fragmento grabado en tres pasadas distintas —primero identificando causas, luego decodificando signos/sentidos y finalmente suspendiendo fuente y efecto para describir solo su morfología.',
    },
    steps: [
      {
        en: 'Select a 15–30 second recording from your Cesta Library and play it once in Causal mode: what physical events and materials caused it?',
        es: 'Selecciona una grabación de 15–30 segundos de tu biblioteca Cesta y escúchala en modo Causal: ¿qué eventos físicos y materiales la causaron?',
      },
      {
        en: 'Play the exact same fragment in Semantic mode: what codes, speech, warnings, social cues, or ecological signals does it carry?',
        es: 'Reproduce el mismo fragmento en modo Semántico: ¿qué códigos, palabras, avisos, señales sociales o ecológicas transmite?',
      },
      {
        en: 'Replay 2–3 times in Reduced mode (écoute réduite): bracket out source and meaning to describe mass, grain, attack, sustain, pitch profile, and spectral envelope.',
        es: 'Repite 2–3 veces en escucha Reducida (écoute réduite): suspende fuente y significado para describir masa, grano, ataque, mantenimiento, perfil melódico y envolvente espectral.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Which sonic traits only became describable during the third (reduced) pass—and where did causal assumptions keep slipping back in?',
        es: '¿Qué rasgos sonoros solo se volvieron descriptibles en la tercera pasada (reducida) y dónde regresaron las suposiciones causales?',
      },
    ],
    author: 'Michel Chion & Pierre Schaeffer',
    workTitle: 'Audio-Vision / Sound: An Acoulogical Treatise',
    year: 2016,
    citation:
      'Chion, M. (2018 [1994]). Audio-Vision: Sound on Screen (Ch. 2, pp. 25–34). Columbia University Press; Chion, M. (2016). Sound: An Acoulogical Treatise. Duke University Press; Schaeffer, P. (2017 [1966]). Treatise on Musical Objects. University of California Press.',
    relatedLexiconIds: [
      'reduced-listening',
      'causal-semantic-listening',
      'sound-object',
      'acoulogy',
      'auditum',
    ],
    tags: ['chion', 'schaeffer', 'reduced-listening', 'morphology'],
  },
  {
    id: 'ihde-focal-fringe',
    origin: 'canonical',
    category: 'phenomenology',
    setting: 'anywhere',
    durationMinutes: 10,
    title: {
      en: 'Focal Core & Fringe Horizon of the Auditory Field',
      es: 'Foco y horizonte periférico del campo auditivo',
    },
    subtitle: {
      en: 'Explore how surround audition differs from visual perspective',
      es: 'Explora en qué se diferencia la audición envolvente de la perspectiva visual',
    },
    summary: {
      en: 'From Don Ihde’s Listening and Voice: notice how the auditory field is omnidirectional—surrounding you simultaneously—and practice shifting one sound from the focal center to the fringe horizon without turning your head.',
      es: 'De Listening and Voice de Don Ihde: observa cómo el campo auditivo es omnidireccional —envolviéndote a la vez— y practica desplazar un sonido del foco central al horizonte periférico sin girar la cabeza.',
    },
    steps: [
      {
        en: 'Sit still facing one direction. Notice how vision has a bounded frame, whereas audition surrounds you 360 degrees.',
        es: 'Siéntate mirando en una sola dirección. Observa cómo la vista tiene un marco acotado, mientras la audición te rodea 360 grados.',
      },
      {
        en: 'Hold a sound behind you in the center of your attention while letting sounds directly in front drop into the fringe.',
        es: 'Sostén un sonido detrás de ti en el centro de tu atención dejando que los sonidos frente a ti caigan a la periferia.',
      },
      {
        en: 'Alternate focus between front, behind, above, and below, noting how silence operates as the horizon of every event.',
        es: 'Alterna el foco entre frente, atrás, arriba y abajo, notando cómo el silencio opera como horizonte de cada evento.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'How did the sense of space change when you placed a sound behind your body at the focal center?',
        es: '¿Cómo cambió tu sentido del espacio al situar en el foco un sonido detrás de tu cuerpo?',
      },
    ],
    author: 'Don Ihde',
    workTitle: 'Listening and Voice: Phenomenologies of Sound',
    year: 2007,
    citation:
      'Ihde, D. (2007). Listening and Voice: Phenomenologies of Sound (2nd ed., Ch. 5–7). SUNY Press.',
    relatedLexiconIds: ['auditory-field', 'auditum', 'coded-silence'],
    tags: ['ihde', 'phenomenology', 'focal-fringe', 'surround'],
  },
  {
    id: 'krause-niche-audit',
    origin: 'canonical',
    category: 'soundscape',
    setting: 'outdoors',
    durationMinutes: 15,
    title: {
      en: 'Acoustic Niche & Tripartite Soundscape Audit',
      es: 'Auditoría de nichos acústicos (biofonía, geofonía, antropofonía)',
    },
    subtitle: {
      en: 'Map frequency and time partitioning across living, geophysical, and human sound',
      es: 'Mapea el reparto de frecuencias y tiempos entre sonidos vivos, geofísicos y humanos',
    },
    summary: {
      en: 'Grounded in Bernie Krause’s Acoustic Niche Hypothesis and soundscape ecology: listen (or inspect a spectrogram) by frequency band—low, mid, high, very high—and separate geophony, biophony, and anthrophony to observe niche partitioning or broadband masking.',
      es: 'Basado en la Hipótesis del Nicho Acústico de Bernie Krause y la ecología del paisaje sonoro: escucha (o observa un espectrograma) por bandas —graves, medios, agudos, muy agudos— separando geofonía, biofonía y antropofonía para detectar partición de nichos o enmascaramiento.',
    },
    steps: [
      {
        en: 'Listen outdoors (ideally dawn or dusk) or inspect a field recording spectrogram in Cesta for 10 minutes.',
        es: 'Escucha al aire libre (idealmente al amanecer o atardecer) o analiza un espectrograma en Cesta durante 10 minutos.',
      },
      {
        en: 'Separate audible sources into Geophony (wind, water, rain), Biophony (birds, insects, amphibians), and Anthrophony (engines, speech, infrastructure).',
        es: 'Separa las fuentes en Geofonía (viento, agua, lluvia), Biofonía (aves, insectos, anfibios) y Antropofonía (motores, voces, infraestructura).',
      },
      {
        en: 'Note which frequency registers (low < 500 Hz, mid 500 Hz–3 kHz, high > 3 kHz) each group occupies and where broadband noise masks biological bands.',
        es: 'Anota qué bandas de frecuencia (graves < 500 Hz, medios 500 Hz–3 kHz, agudos > 3 kHz) ocupa cada grupo y dónde el ruido de banda ancha enmascara bandas biológicas.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Did distinct species occupy separate pitch bands or alternate in time—and where did anthrophony overlap them?',
        es: '¿Ocuparon las especies bandas de altura separadas o alternaron en el tiempo, y dónde se superpuso la antropofonía?',
      },
    ],
    author: 'Bernie Krause',
    workTitle: 'The Great Animal Orchestra / Soundscape Ecology',
    year: 2012,
    citation:
      'Krause, B. (2012). The Great Animal Orchestra: Finding the Origins of Music in the World’s Wild Places. Little, Brown; Pijanowski, B. C., Villanueva-Rivera, L. J., Dumyahn, S. L., Farina, A., Krause, B. L., et al. (2011). Soundscape Ecology. BioScience, 61(3), 203–216.',
    relatedLexiconIds: ['biophony-geophony-anthrophony', 'acoustic-niche', 'digital-bioacoustics'],
    tags: ['krause', 'bioacoustics', 'niche', 'ecology'],
  },
  {
    id: 'augoyard-sonic-effects',
    origin: 'canonical',
    category: 'field_practice',
    setting: 'outdoors',
    durationMinutes: 15,
    title: {
      en: 'Everyday Sonic Effects Field Inventory',
      es: 'Inventario de efectos sonoros cotidianos',
    },
    subtitle: {
      en: 'Observe cut-out, drone, masking, reverberation, and ubiquity in built space',
      es: 'Observa corte, bordón, enmascaramiento, reverberación y ubicuidad en el espacio construido',
    },
    summary: {
      en: 'From CRESSON’s Sonic Experience (Augoyard & Torgue): rather than cataloging isolated sound objects, listen for relational sonic effects produced jointly by architecture, signal, and perception—such as cut-out (abrupt drop), drone, masking, reverberation, and ubiquity (unlocalizable source).',
      es: 'De Sonic Experience del grupo CRESSON (Augoyard y Torgue): en lugar de catalogar objetos aislados, escucha los efectos sonoros relacionales producidos entre arquitectura, señal y percepción —como corte brusco, bordón (drone), enmascaramiento, reverberación y ubicuidad (fuente ilocalizable).',
    },
    steps: [
      {
        en: 'Walk through an urban or architectural site (plaza, arcade, stairwell, street corner) for 10 minutes.',
        es: 'Recorre un lugar urbano o arquitectónico (plaza, pasaje, escalera, esquina) durante 10 minutos.',
      },
      {
        en: 'Identify at least three distinct sonic effects: a drone (persistent continuous band), a masking event, a reverberant tail, a sharp cut-out, or a ubiquity effect where direction is impossible to pinpoint.',
        es: 'Identifica al menos tres efectos sonoros: un bordón (banda continua), un enmascaramiento, una reverberación, un corte brusco o un efecto de ubicuidad sin dirección localizable.',
      },
      {
        en: 'Record the physical geometry and material surfaces (concrete, foliage, glass, water) contributing to each effect.',
        es: 'Registra la geometría física y los materiales (hormigón, follaje, vidrio, agua) que producen cada efecto.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Which architectural or urban surfaces acted as active acoustic instruments during your walk?',
        es: '¿Qué superficies arquitectónicas o urbanas actuaron como instrumentos acústicos activos durante tu recorrido?',
      },
    ],
    author: 'Jean-François Augoyard & Henry Torgue',
    workTitle: 'Sonic Experience: A Guide to Everyday Sounds',
    year: 2005,
    citation:
      'Augoyard, J.-F., & Torgue, H. (Eds.). (2005). Sonic Experience: A Guide to Everyday Sounds. McGill-Queen’s University Press.',
    relatedLexiconIds: ['sonic-effect', 'soundscape', 'soundwalk'],
    tags: ['augoyard', 'torgue', 'cresson', 'architecture'],
  },
  {
    id: 'harris-scorescape',
    origin: 'canonical',
    category: 'field_practice',
    setting: 'anywhere',
    durationMinutes: 15,
    title: {
      en: 'Scorescape: Reading the Environment as a Score',
      es: 'Scorescape: leer el entorno como partitura',
    },
    subtitle: {
      en: 'Translate live environmental cues into a concise text or graphic listening score',
      es: 'Traduce señales ambientales en vivo en una breve partitura textual o gráfica de escucha',
    },
    summary: {
      en: 'From Yolande Harris’s Scorescapes: treat the environment not as passive raw material to capture, but as a living score that guides attention, timing, and movement—then draft a short score another listener can enact elsewhere.',
      es: 'De Scorescapes de Yolande Harris: trata el entorno no como materia pasiva que extraer, sino como una partitura viva que guía atención, tiempo y movimiento, y redacta una breve partitura que otra persona pueda activar en otro lugar.',
    },
    steps: [
      {
        en: 'Listen for five minutes to recurring rhythms, pauses, and relational cues in your surroundings.',
        es: 'Escucha durante cinco minutos los ritmos recurrentes, pausas y señales relacionales de tu entorno.',
      },
      {
        en: 'Identify three environmental cues that can act as triggers (e.g., "whenever a distant vehicle fades, shift attention to the nearest texture").',
        es: 'Identifica tres señales ambientales que funcionen como detonantes (p. ej., «cuando se apague un vehículo lejano, atiende a la textura más cercana»).',
      },
      {
        en: 'Write a 3–5 line playable listening score and test it once in place.',
        es: 'Escribe una partitura de escucha de 3–5 líneas y pruébala una vez en el lugar.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'How did framing the place as a score shift your role from passive observer to situated participant?',
        es: '¿Cómo transformó pensar el lugar como partitura tu papel de observador pasivo a participante situado?',
      },
    ],
    author: 'Yolande Harris',
    workTitle: 'Scorescapes: On Sound, Environment and Sonic Consciousness',
    year: 2015,
    citation:
      'Harris, Y. (2015 [2011]). Scorescapes: On Sound, Environment and Sonic Consciousness (Ch. 2: Score as Environment). Leiden University / docARTES.',
    relatedLexiconIds: ['scorescape', 'acoustemology', 'deep-listening'],
    tags: ['harris', 'score', 'composition', 'environment'],
  },
  {
    id: 'loveless-situated-unheard',
    origin: 'canonical',
    category: 'critical_situated',
    setting: 'anywhere',
    durationMinutes: 15,
    title: {
      en: 'Situated Listening: Attending to the Unheard',
      es: 'Escucha situada: atender a lo inaudito y lo excluido',
    },
    subtitle: {
      en: 'Name your listening position, apparatus, and what remains absent or unheard',
      es: 'Nombra tu posición de escucha, tu aparato y lo que permanece ausente o inaudible',
    },
    summary: {
      en: 'Grounded in Situated Listening: Attending to the Unheard (Loveless, Rennie, Søndergaard & Zinovieff, 2025): explicitly document who is listening, from which body, permission, and technical apparatus, and examine what social, ecological, or infrastructural forces render certain voices unheard.',
      es: 'Basado en Situated Listening: Attending to the Unheard (Loveless, Rennie, Søndergaard y Zinovieff, 2025): documenta explícitamente quién escucha, desde qué cuerpo, permiso y aparato técnico, y examina qué fuerzas sociales, ecológicas o infraestructurales vuelven inaudibles ciertas voces.',
    },
    steps: [
      {
        en: 'Before listening or recording, write three lines naming your position: why you are here, what permissions you hold, and what your body or microphone filters out.',
        es: 'Antes de escuchar o grabar, escribe tres líneas nombrando tu posición: por qué estás aquí, qué permisos tienes y qué filtra tu cuerpo o micrófono.',
      },
      {
        en: 'Listen for five minutes to what is present, then spend five minutes listing what is conspicuously absent, silenced, or outside human/transducer bandwidth.',
        es: 'Escucha cinco minutos lo presente y dedica cinco minutos a anotar lo ausente, silenciado o fuera del rango humano o del transductor.',
      },
      {
        en: 'Note any sound you should choose NOT to record out of consent, privacy, or care.',
        es: 'Señala cualquier sonido que debas elegir NO grabar por consentimiento, privacidad o cuidado.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'What did you notice once you asked what was absent—and what responsibilities accompany archiving this place?',
        es: '¿Qué percibiste al preguntarte por lo ausente y qué responsabilidades acompañan archivar este lugar?',
      },
    ],
    author: 'Stephanie Loveless, Tullis Rennie, Morten Søndergaard & Freya Zinovieff',
    workTitle: 'Situated Listening: Attending to the Unheard',
    year: 2025,
    citation:
      'Loveless, S., Rennie, T., Søndergaard, M., & Zinovieff, F. (Eds.). (2025). Situated Listening: Attending to the Unheard. Routledge.',
    relatedLexiconIds: [
      'situated-listening',
      'honest-absence',
      'extractive-listening',
      'acoulogical-realism',
    ],
    tags: ['situated-listening', 'ethics', 'absence', 'positionality'],
  },
  {
    id: 'wright-voegelin-critical-record',
    origin: 'canonical',
    category: 'critical_situated',
    setting: 'recorded_audio',
    durationMinutes: 15,
    title: {
      en: 'Suspicious Listening: Pressing Record & Pressing Play',
      es: 'Escucha crítica: pulsar grabar y pulsar reproducir',
    },
    subtitle: {
      en: 'Trace the gap between field capture, microphone mediation, and playback elsewhere',
      es: 'Rastrea la brecha entre la captura en campo, la mediación del micrófono y la reproducción en otro lugar',
    },
    summary: {
      en: 'Synthesized from Mark Peter Wright’s Listening After Nature (2022) and Salomé Voegelin’s Listening to Noise and Silence (2010): interrogate where "the field" begins and ends by comparing a live listening note made on site with a re-listening note made later through headphones or loudspeakers.',
      es: 'Sintetizado de Listening After Nature de Mark Peter Wright (2022) y Listening to Noise and Silence de Salomé Voegelin (2010): cuestiona dónde empieza y termina «el campo» comparando una nota de escucha in situ con una re-escucha posterior por audífonos o altavoces.',
    },
    steps: [
      {
        en: 'Choose a recorded Item in Cesta (or make a 2-minute field recording) and read any on-site listening record first.',
        es: 'Elige un ítem grabado en Cesta (o realiza una grabación de 2 minutos) y lee primero cualquier registro de escucha in situ.',
      },
      {
        en: 'Re-listen in a completely different space (headphones or room speakers). Notice microphone self-noise, wind handling, proximity bias, and framing choices.',
        es: 'Vuelve a escucharlo en un espacio distinto (audífonos o altavoces). Nota el ruido propio del micrófono, el manejo del viento, la proximidad y el encuadre.',
      },
      {
        en: 'Write a separate listening record describing what playback amplified, erased, or transformed—keeping both accounts side by side without collapsing them.',
        es: 'Escribe un registro de escucha separado describiendo qué amplificó, borró o transformó la reproducción, manteniendo ambos relatos lado a lado sin fusionarlos.',
      },
    ],
    reflectionPrompts: [
      {
        en: 'Where is "the field" in this recording—the original site, the microphone capsule, the codec, or the playback room?',
        es: '¿Dónde está «el campo» en esta grabación: el sitio original, la cápsula del micrófono, el códec o la sala de reproducción?',
      },
    ],
    author: 'Mark Peter Wright & Salomé Voegelin',
    workTitle: 'Listening After Nature / Listening to Noise and Silence',
    year: 2022,
    citation:
      'Wright, M. P. (2022). Listening After Nature: Field Recording, Ecology, Critical Practice (Conclusion, pp. 147–158). Bloomsbury; Voegelin, S. (2010). Listening to Noise and Silence: Towards a Philosophy of Sound Art. Continuum.',
    relatedLexiconIds: ['apparatus', 'acousmatic', 'plural-listening', 'acoulogical-realism'],
    tags: ['wright', 'voegelin', 'field-recording', 're-listening', 'mediation'],
  },
]
