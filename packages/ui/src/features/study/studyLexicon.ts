import type { LexiconEntry } from './studyTypes.js'

/**
 * Universal bilingual Study Lexicon grounded in the canonical LISTENING.md
 * concept registry (CC BY-SA 4.0) and foundational sound-studies literature
 * grounded in foundational published listening literature (Schafer, Schaeffer, Chion, Oliveros, Feld, Ihde,
 * Augoyard & Torgue, Krause, Sterne, Kane, Barad, Harris, Loveless et al.).
 */
export const STUDY_LEXICON: readonly LexiconEntry[] = [
  {
    id: 'acoulogy',
    term: { en: 'Acoulogy', es: 'Aculogía' },
    domain: 'acoulogy',
    definition: {
      en: 'The study of what is heard and of the processes by which listening forms its objects, keeping vibration, perception, attention, memory, and consequence connected without collapsing them into a single word "sound."',
      es: 'El estudio de lo oído y de los procesos mediante los cuales la escucha forma sus objetos, manteniendo conectados vibración, percepción, atención, memoria y consecuencia sin colapsarlos bajo la sola palabra «sonido».',
    },
    context: {
      en: 'Introduced by Pierre Schaeffer as a science of heard sound and expanded by Michel Chion into a rigorous discourse on listening mechanisms; extended in LISTENING.md toward situated human–machine listening.',
      es: 'Introducida por Pierre Schaeffer como ciencia del sonido oído y ampliada por Michel Chion hacia un discurso riguroso sobre los mecanismos de escucha; extendida en LISTENING.md hacia la escucha situada humano–máquina.',
    },
    references: [
      'Chion, M. (2016). Sound: An Acoulogical Treatise. Duke University Press.',
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
    ],
    relatedExerciseIds: ['chion-three-listening-modes'],
    relatedTermIds: ['auditum', 'reduced-listening', 'acoulogical-realism'],
  },
  {
    id: 'acousmatic',
    term: { en: 'Acousmatic', es: 'Acusmático' },
    domain: 'acoulogy',
    definition: {
      en: 'A listening condition in which sound is heard apart from direct sight of its cause or source. Separation sharpens auditory attention but never erases the bodies, devices, rooms, and routes making it possible.',
      es: 'Condición de escucha en la que un sonido se oye sin ver directamente su causa o fuente. La separación agudiza la atención auditiva, pero no borra los cuerpos, dispositivos, salas y rutas que la hacen posible.',
    },
    context: {
      en: 'Central to Pierre Schaeffer’s reduced listening; historically examined by Brian Kane as a shifting technical and cultural curtain rather than a timeless veil.',
      es: 'Central en la escucha reducida de Pierre Schaeffer; analizada históricamente por Brian Kane como una cortina técnica y cultural cambiante más que un velo atemporal.',
    },
    references: [
      'Kane, B. (2014). Sound Unseen: Acousmatic Sound in Theory and Practice. Oxford University Press.',
      'Schaeffer, P. (2017 [1966]). Treatise on Musical Objects. University of California Press.',
    ],
    relatedExerciseIds: ['chion-three-listening-modes', 'wright-voegelin-critical-record'],
    relatedTermIds: ['reduced-listening', 'sound-object', 'apparatus'],
  },
  {
    id: 'auditum',
    term: { en: 'Auditum', es: 'Auditum (lo oído)' },
    domain: 'acoulogy',
    definition: {
      en: 'Something heard: a mutable perceptual object that persists across re-listenings without collapsing into a raw waveform, file, transcript, or single physical cause.',
      es: 'Aquello que ha sido oído: un objeto perceptivo mutable que persiste a través de re-escuchas sin reducirse a una onda cruda, un archivo, una transcripción o una sola causa física.',
    },
    context: {
      en: 'From the Latin neuter participle audītus, adopted by Michel Chion (2016) and LISTENING.md to distinguish the heard event from physical vibration and technical representation.',
      es: 'Del participio neutro latino audītus, adoptado por Michel Chion (2016) y LISTENING.md para distinguir el evento oído de la vibración física y su representación técnica.',
    },
    references: [
      'Chion, M. (2016). Sound: An Acoulogical Treatise (pp. 221–222). Duke University Press.',
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
    ],
    relatedExerciseIds: [
      'chion-three-listening-modes',
      'oliveros-recognition',
      'ihde-focal-fringe',
    ],
    relatedTermIds: ['acoulogy', 'sound-object', 'plural-listening'],
  },
  {
    id: 'reduced-listening',
    term: { en: 'Reduced Listening (Écoute réduite)', es: 'Escucha reducida (Écoute réduite)' },
    domain: 'acoulogy',
    definition: {
      en: 'An intentional listening attitude that brackets out a sound’s cause, effect, and semantic meaning in order to attend directly to its intrinsic morphological traits: mass, grain, attack, sustain, pitch, and dynamic contour.',
      es: 'Actitud intencional de escucha que pone entre paréntesis la causa, el efecto y el significado semántico de un sonido para atender directamente a sus rasgos morfológicos intrínsecos: masa, grano, ataque, mantenimiento, altura y perfil dinámico.',
    },
    context: {
      en: 'Formulated by Pierre Schaeffer via Husserlian epoché and enabled by phonofixation (repeated playback of a recorded fragment); later critically reframed by Michel Chion, Brian Kane, and François J. Bonnet.',
      es: 'Formulada por Pierre Schaeffer a partir de la epojé husserliana y posibilitada por la fonofijación (repetición de un fragmento grabado); revisada críticamente por Michel Chion, Brian Kane y François J. Bonnet.',
    },
    references: [
      'Chion, M. (2009 [1983]). Guide to Sound Objects. INA-GRM.',
      'Chion, M. (2016). Sound: An Acoulogical Treatise. Duke University Press.',
      'Kane, B. (2014). Sound Unseen. Oxford University Press.',
    ],
    relatedExerciseIds: ['chion-three-listening-modes', 'oliveros-recognition'],
    relatedTermIds: ['causal-semantic-listening', 'sound-object', 'acousmatic'],
  },
  {
    id: 'causal-semantic-listening',
    term: { en: 'Causal & Semantic Listening', es: 'Escucha causal y semántica' },
    domain: 'acoulogy',
    definition: {
      en: 'Two everyday listening modes defined by Michel Chion: causal listening seeks information about the physical source or event producing a sound, while semantic listening decodes a cultural or linguistic sign system (speech, Morse, sirens).',
      es: 'Dos modos cotidianos de escucha definidos por Michel Chion: la escucha causal busca información sobre la fuente física o el evento que produce el sonido, mientras la escucha semántica decodifica un sistema cultural o lingüístico de signos.',
    },
    context: {
      en: 'In field recording and archiving, separating what we infer about a source from what a sound signifies—and from its raw acoustic morphology—prevents undocumented assumptions from posing as facts.',
      es: 'En la grabación de campo y el archivo, separar lo que inferimos sobre la fuente de lo que significa —y de su morfología acústica— evita que suposiciones sin evidencia pasen por hechos.',
    },
    references: [
      'Chion, M. (2018 [1994]). Audio-Vision: Sound on Screen. Columbia University Press.',
    ],
    relatedExerciseIds: ['chion-three-listening-modes'],
    relatedTermIds: ['reduced-listening', 'ladder-of-claims'],
  },
  {
    id: 'sound-object',
    term: { en: 'Sound Object (Objet sonore)', es: 'Objeto sonoro (Objet sonore)' },
    domain: 'acoulogy',
    definition: {
      en: 'A perceptual unit constituted through reduced listening—neither the vibrating instrument nor the magnetic/digital recording medium, but the heard phenomenon defined by its own morphological contours.',
      es: 'Unidad perceptiva constituida mediante la escucha reducida: no es el instrumento vibrante ni el soporte grabado, sino el fenómeno oído definido por sus propios contornos morfológicos.',
    },
    context: {
      en: 'Pierre Schaeffer distinguished the sound object from the physical signal and the musical note, opening a descriptive taxonomy usable across environmental, electroacoustic, and instrumental sound.',
      es: 'Pierre Schaeffer distinguió el objeto sonoro de la señal física y de la nota musical, abriendo una taxonomía descriptiva aplicable al sonido ambiental, electroacústico e instrumental.',
    },
    references: [
      'Schaeffer, P. (2017 [1966]). Treatise on Musical Objects. University of California Press.',
      'Chion, M. (2009 [1983]). Guide to Sound Objects. INA-GRM.',
    ],
    relatedExerciseIds: ['chion-three-listening-modes'],
    relatedTermIds: ['reduced-listening', 'auditum', 'acousmatic'],
  },
  {
    id: 'soundscape',
    term: { en: 'Soundscape', es: 'Paisaje sonoro (Soundscape)' },
    domain: 'ecology',
    definition: {
      en: 'The total acoustic environment of a place—indoors or outdoors—understood as a dynamic ecological, social, and cultural field shaped by living organisms, weather, built surfaces, and human activity.',
      es: 'El entorno acústico total de un lugar —interior o exterior— comprendido como un campo dinámico ecológico, social y cultural moldeado por seres vivos, clima, superficies construidas y actividad humana.',
    },
    context: {
      en: 'Popularized by R. Murray Schafer and the World Soundscape Project (1970s), framing acoustic design and environmental listening as shared civic and ecological stewardship.',
      es: 'Popularizado por R. Murray Schafer y el World Soundscape Project (años 1970), planteando el diseño acústico y la escucha ambiental como cuidado cívico y ecológico compartido.',
    },
    references: [
      'Schafer, R. M. (1994 [1977]). The Soundscape: Our Sonic Environment and the Tuning of the World. Destiny Books.',
      'Schafer, R. M. (1992). A Sound Education. Arcana Editions.',
    ],
    relatedExerciseIds: ['schafer-sound-list', 'schafer-acoustic-horizon', 'westerkamp-soundwalk'],
    relatedTermIds: ['keynote-signal-soundmark', 'soundwalk', 'biophony-geophony-anthrophony'],
  },
  {
    id: 'soundwalk',
    term: { en: 'Soundwalk', es: 'Caminata sonora (Soundwalk)' },
    domain: 'ecology',
    definition: {
      en: 'A structured practice of walking silently while attending to the changing acoustic environment, turning movement, distance, thresholds, and bodily orientation into a method of place-based inquiry.',
      es: 'Práctica estructurada de caminar en silencio atendiendo al entorno acústico cambiante, convirtiendo el desplazamiento, la distancia, los umbrales y la orientación corporal en método de investigación situada.',
    },
    context: {
      en: 'Developed by Hildegard Westerkamp and the World Soundscape Project; rigorous documentation records route, time, weather, pace, instructions, and differences among listeners.',
      es: 'Desarrollada por Hildegard Westerkamp y el World Soundscape Project; su documentación rigurosa registra ruta, hora, clima, ritmo, consignas y diferencias entre escuchas.',
    },
    references: [
      'Westerkamp, H. (1974). Soundwalking. Sound Heritage, 3(4), 18–27.',
      'Porcello, T., & Patch, J. (2022). Re-Making Sound: An Experiential Approach to Sound Studies. Bloomsbury.',
    ],
    relatedExerciseIds: ['westerkamp-soundwalk', 'oliveros-native-walk', 'augoyard-sonic-effects'],
    relatedTermIds: ['soundscape', 'deep-listening', 'sonic-effect'],
  },
  {
    id: 'keynote-signal-soundmark',
    term: { en: 'Keynote, Signal & Soundmark', es: 'Tónica, señal y marca sonora' },
    domain: 'ecology',
    definition: {
      en: 'Schafer’s three structural layers of a soundscape: keynotes are continuous background sounds setting a place’s tonal anchor; signals are foreground sounds listened to consciously; soundmarks are community-recognized acoustic landmarks.',
      es: 'Las tres capas estructurales de un paisaje sonoro según Schafer: las tónicas son fondos continuos que anclan el tono del lugar; las señales son sonidos de primer plano escuchados conscientemente; las marcas sonoras son hitos acústicos reconocidos por una comunidad.',
    },
    context: {
      en: 'Useful when tagging Cesta Items so archival searches can distinguish persistent ambient baselines from intermittent signals and culturally significant soundmarks.',
      es: 'Útiles al etiquetar ítems en Cesta para distinguir en el archivo las bases ambientales persistentes de las señales intermitentes y los hitos sonoros comunitarios.',
    },
    references: ['Schafer, R. M. (1994 [1977]). The Soundscape (pp. 9–10). Destiny Books.'],
    relatedExerciseIds: ['schafer-sound-list', 'westerkamp-soundwalk'],
    relatedTermIds: ['soundscape', 'biophony-geophony-anthrophony'],
  },
  {
    id: 'biophony-geophony-anthrophony',
    term: { en: 'Biophony, Geophony & Anthrophony', es: 'Biofonía, geofonía y antropofonía' },
    domain: 'ecology',
    definition: {
      en: 'A tripartite ecological classification of environmental sound: biophony (non-human biological vocalizations and stridulations), geophony (wind, water, rain, earth movement), and anthrophony (human speech, tools, transport, and infrastructure).',
      es: 'Clasificación ecológica tripartita del sonido ambiental: biofonía (vocalizaciones y sonidos biológicos no humanos), geofonía (viento, agua, lluvia, movimiento telúrico) y antropofonía (voz humana, herramientas, transporte e infraestructura).',
    },
    context: {
      en: 'Introduced by Bernie Krause and adopted widely in soundscape ecology to analyze habitat health and anthropogenic masking.',
      es: 'Introducida por Bernie Krause y adoptada en la ecología del paisaje sonoro para analizar la salud del hábitat y el enmascaramiento antropogénico.',
    },
    references: [
      'Krause, B. (2012). The Great Animal Orchestra. Little, Brown.',
      'Pijanowski, B. C., et al. (2011). Soundscape Ecology. BioScience, 61(3), 203–216.',
    ],
    relatedExerciseIds: ['krause-niche-audit'],
    relatedTermIds: ['acoustic-niche', 'digital-bioacoustics', 'soundscape'],
  },
  {
    id: 'acoustic-niche',
    term: { en: 'Acoustic Niche Hypothesis', es: 'Hipótesis del nicho acústico' },
    domain: 'ecology',
    definition: {
      en: 'The ecological principle that co-evolving species in intact habitats partition available frequency bands and time slots so their acoustic communications avoid overlapping and masking one another.',
      es: 'Principio ecológico según el cual las especies que coevolucionan en hábitats íntegros reparten las bandas de frecuencia y franjas horarias disponibles para evitar superponerse y enmascararse.',
    },
    context: {
      en: 'Directly visible in Cesta’s spectrograms: dawn and dusk choruses reveal distinct spectral lanes that broadband mechanical noise can rapidly collapse.',
      es: 'Visible directamente en los espectrogramas de Cesta: los coros del amanecer y atardecer muestran carriles espectrales definidos que el ruido mecánico de banda ancha puede colapsar rápidamente.',
    },
    references: ['Krause, B. (2012). The Great Animal Orchestra. Little, Brown.'],
    relatedExerciseIds: ['krause-niche-audit'],
    relatedTermIds: ['biophony-geophony-anthrophony', 'digital-bioacoustics'],
  },
  {
    id: 'digital-bioacoustics',
    term: { en: 'Digital Bioacoustics', es: 'Bioacústica digital' },
    domain: 'ecology',
    definition: {
      en: 'Computational and sensor-assisted listening to non-human vocalizations and habitats—such as local BirdNET species classifiers—whose outputs remain probabilistic inferences requiring ecological context and human verification.',
      es: 'Escucha computacional y asistida por sensores de vocalizaciones y hábitats no humanos —como los clasificadores locales BirdNET— cuyos resultados siguen siendo inferencias probabilísticas que exigen contexto ecológico y verificación humana.',
    },
    context: {
      en: 'In Cesta, bioacoustic detections are stored as machine-authored Listening Records marked "inferred" with full model provenance, never conflated with human "heard" testimony.',
      es: 'En Cesta, las detecciones bioacústicas se guardan como registros de escucha de máquina marcados como «inferido» con procedencia completa del modelo, sin confundirse jamás con el testimonio humano «oído».',
    },
    references: [
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
      'Kahl, S., Wood, C. M., Eibl, M., & Klinck, H. (2021). BirdNET: A deep learning solution for avian diversity monitoring. Ecological Informatics, 61.',
    ],
    relatedExerciseIds: ['krause-niche-audit'],
    relatedTermIds: ['machine-listening', 'ladder-of-claims', 'acoustic-niche'],
  },
  {
    id: 'deep-listening',
    term: { en: 'Deep Listening', es: 'Escucha profunda (Deep Listening)' },
    domain: 'phenomenology',
    definition: {
      en: 'Pauline Oliveros’s practice of expanding auditory awareness across the whole space-time continuum of sound—balancing focal attention on detail with global, inclusive attention to the surrounding field, memory, and imagination.',
      es: 'Práctica desarrollada por Pauline Oliveros para expandir la conciencia auditiva por todo el continuo espacio-temporal del sonido, equilibrando la atención focal en el detalle con la atención global e inclusiva al campo, la memoria y la imaginación.',
    },
    context: {
      en: 'Distinguishes passive hearing (physiological reception) from active, lifelong listening practice open to anyone regardless of musical training.',
      es: 'Distingue el oír pasivo (recepción fisiológica) de una práctica activa de escucha abierta a cualquier persona independientemente de su formación musical.',
    },
    references: [
      'Oliveros, P. (2005). Deep Listening: A Composer’s Sound Practice. iUniverse.',
      'Oliveros, P. (1974). Sonic Meditations. Smith Publications.',
    ],
    relatedExerciseIds: [
      'oliveros-native-walk',
      'oliveros-environmental-dialogue',
      'oliveros-recognition',
      'oliveros-internal-external',
    ],
    relatedTermIds: ['auditory-field', 'soundwalk', 'scorescape'],
  },
  {
    id: 'auditory-field',
    term: { en: 'Auditory Field (Focal & Fringe)', es: 'Campo auditivo (foco y periferia)' },
    domain: 'phenomenology',
    definition: {
      en: 'Don Ihde’s phenomenological account of listening as a 360-degree surrounding field with a shifting focal core and an ever-present fringe horizon bounded by silence.',
      es: 'Descripción fenomenológica de Don Ihde que concibe la escucha como un campo envolvente de 360 grados con un núcleo focal cambiante y un horizonte periférico delimitado por el silencio.',
    },
    context: {
      en: 'Contrasts with the forward-facing cone of vision and explains why directional microphones always enact a dramatic spatial cut compared with embodied audition.',
      es: 'Contrasta con el cono frontal de la visión y explica por qué los micrófonos direccionales realizan siempre un recorte espacial drástico frente a la audición encarnada.',
    },
    references: ['Ihde, D. (2007). Listening and Voice: Phenomenologies of Sound. SUNY Press.'],
    relatedExerciseIds: [
      'ihde-focal-fringe',
      'schafer-acoustic-horizon',
      'oliveros-internal-external',
    ],
    relatedTermIds: ['deep-listening', 'coded-silence', 'apparatus'],
  },
  {
    id: 'sonic-effect',
    term: { en: 'Sonic Effect (Effet sonore)', es: 'Efecto sonoro (Effet sonore)' },
    domain: 'phenomenology',
    definition: {
      en: 'A relational interaction between a physical acoustic signal, the architectural or natural environment, and the perceiving listener (e.g., masking, drone, reverberation, cut-out, ubiquity, Lombard effect).',
      es: 'Interacción relacional entre una señal acústica física, el entorno arquitectónico o natural y quien escucha (p. ej., enmascaramiento, bordón, reverberación, corte brusco, ubicuidad, efecto Lombard).',
    },
    context: {
      en: 'Developed by the CRESSON research collective in Grenoble as an interdisciplinary bridge between acoustics, architecture, urbanism, and qualitative listening.',
      es: 'Desarrollado por el colectivo de investigación CRESSON en Grenoble como puente interdisciplinario entre acústica, arquitectura, urbanismo y escucha cualitativa.',
    },
    references: [
      'Augoyard, J.-F., & Torgue, H. (Eds.). (2005). Sonic Experience: A Guide to Everyday Sounds. McGill-Queen’s University Press.',
    ],
    relatedExerciseIds: ['augoyard-sonic-effects', 'schafer-acoustic-shadows'],
    relatedTermIds: ['soundscape', 'soundwalk'],
  },
  {
    id: 'scorescape',
    term: { en: 'Scorescape', es: 'Scorescape (partitura-paisaje)' },
    domain: 'phenomenology',
    definition: {
      en: 'Yolande Harris’s concept of treating an environment as a living score—and a score as a relational bridge linking body, sound, technology, and place.',
      es: 'Concepto de Yolande Harris que propone tratar el entorno como una partitura viva y a la partitura como un puente relacional entre cuerpo, sonido, tecnología y lugar.',
    },
    context: {
      en: 'Connects directly with Cesta’s Composer workstation, where recordings, field notes, listenings, and coded silences are arranged along a shared timeline.',
      es: 'Se conecta directamente con el Compositor de Cesta, donde grabaciones, notas, escuchas y silencios codificados se organizan sobre una línea temporal compartida.',
    },
    references: [
      'Harris, Y. (2015 [2011]). Scorescapes: On Sound, Environment and Sonic Consciousness. Leiden University.',
    ],
    relatedExerciseIds: ['harris-scorescape'],
    relatedTermIds: ['deep-listening', 'coded-silence'],
  },
  {
    id: 'audile-technique',
    term: { en: 'Audile Technique', es: 'Técnica audil (Audile technique)' },
    domain: 'phenomenology',
    definition: {
      en: 'Jonathan Sterne’s term for learned, historically situated, instrumental practices of listening (such as medical auscultation, telegraphy, or audio engineering) that train the ear as a technical discipline.',
      es: 'Término de Jonathan Sterne para las prácticas instrumentales, aprendidas e históricamente situadas de escucha (como la auscultación médica, la telegrafía o la ingeniería de audio) que entrenan el oído como técnica.',
    },
    context: {
      en: 'Denaturalizes listening: neither human expertise nor machine classifiers are "natural" mirrors of reality—both rely on trained techniques and instruments.',
      es: 'Desnaturaliza la escucha: ni la pericia humana ni los clasificadores automáticos son espejos «naturales» de la realidad; ambos dependen de técnicas entrenadas e instrumentos.',
    },
    references: [
      'Sterne, J. (2003). The Audible Past: Cultural Origins of Sound Reproduction. Duke University Press.',
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
    ],
    relatedExerciseIds: ['wright-voegelin-critical-record'],
    relatedTermIds: ['apparatus', 'acoustemology'],
  },
  {
    id: 'acoustemology',
    term: { en: 'Acoustemology', es: 'Acustemología' },
    domain: 'phenomenology',
    definition: {
      en: 'Steven Feld’s synthesis of "acoustic" and "epistemology": sound and listening understood as a relational way of knowing, remembering, and inhabiting place.',
      es: 'Síntesis de Steven Feld entre «acústica» y «epistemología»: el sonido y la escucha entendidos como una forma relacional de conocer, recordar y habitar un lugar.',
    },
    context: {
      en: 'Rooted in Feld’s long-term fieldwork with the Bosavi (Kaluli) people of Papua New Guinea and widely applied in community sound archives to honor local sonic knowledge.',
      es: 'Enraizada en el trabajo de campo de Feld con el pueblo bosavi (kaluli) de Papúa Nueva Guinea y aplicada en archivos sonoros comunitarios para honrar los saberes sonoros locales.',
    },
    references: [
      'Feld, S. (2012 [1982]). Sound and Sentiment: Birds, Weeping, Poetics, and Song in Kaluli Expression (3rd ed.). Duke University Press.',
      'Rice, T., & Feld, S. (2021). Questioning Acoustemology. Sound Studies, 7(1).',
    ],
    relatedExerciseIds: ['oliveros-environmental-dialogue', 'harris-scorescape'],
    relatedTermIds: ['situated-listening', 'plural-listening'],
  },
  {
    id: 'situated-listening',
    term: { en: 'Situated Listening', es: 'Escucha situada' },
    domain: 'situated',
    definition: {
      en: 'A theoretical and methodological practice recognizing that every act of listening occurs from a specific body, place, power relation, cultural history, and technical apparatus—never from an unmarked "view from nowhere."',
      es: 'Práctica teórica y metodológica que reconoce que todo acto de escucha ocurre desde un cuerpo, lugar, relación de poder, historia cultural y aparato técnico específicos, nunca desde una posición neutra o universal.',
    },
    context: {
      en: 'Cesta embodies situated listening structurally: every Listening Record attaches author identity, date/time, place, method, conditions, and explicit consent/rights metadata.',
      es: 'Cesta encarna estructuralmente la escucha situada: cada registro de escucha vincula autoría, fecha/hora, lugar, método, condiciones y metadatos explícitos de consentimiento y derechos.',
    },
    references: [
      'Loveless, S., Rennie, T., Søndergaard, M., & Zinovieff, F. (Eds.). (2025). Situated Listening: Attending to the Unheard. Routledge.',
    ],
    relatedExerciseIds: ['loveless-situated-unheard', 'wright-voegelin-critical-record'],
    relatedTermIds: ['acoulogical-realism', 'plural-listening', 'honest-absence'],
  },
  {
    id: 'plural-listening',
    term: { en: 'Plural Listening', es: 'Escucha plural' },
    domain: 'situated',
    definition: {
      en: 'Holding multiple attributed accounts of the same sonic encounter side by side without collapsing, averaging, or ranking them into a single authoritative voice.',
      es: 'Sostener múltiples relatos atribuidos de un mismo encuentro sonoro lado a lado sin fusionarlos, promediarlos ni jerarquizarlos bajo una sola voz autorizada.',
    },
    context: {
      en: 'Directly reflects Cesta’s core domain invariant: human, collective, and machine Listening Records remain separate, immutable, addressable records on one Item.',
      es: 'Refleja directamente un invariante central de Cesta: los registros de escucha humanos, colectivos y de máquina permanecen separados, inmutables y direccionables en un mismo ítem.',
    },
    references: [
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
      'Voegelin, S. (2019). The Political Possibility of Sound. Bloomsbury.',
    ],
    relatedExerciseIds: ['wright-voegelin-critical-record', 'loveless-situated-unheard'],
    relatedTermIds: ['situated-listening', 'centaur-listening', 'auditum'],
  },
  {
    id: 'acoulogical-realism',
    term: { en: 'Acoulogical Realism', es: 'Realismo aculógico' },
    domain: 'situated',
    definition: {
      en: 'An epistemic commitment treating listening as a material, technical, and situated operation through which reality becomes audible and accountable: every cut remains traceable to the apparatus and evidence that made it.',
      es: 'Compromiso epistémico que trata la escucha como una operación material, técnica y situada mediante la cual lo real se vuelve audible y auditable: cada recorte permanece trazable al aparato y la evidencia que lo produjo.',
    },
    context: {
      en: 'Adapts Karen Barad’s account of apparatuses to audition: several listenings of one event are legitimate, whereas unattributed fabrications are not.',
      es: 'Adapta la noción de aparato de Karen Barad a la audición: múltiples escuchas de un evento son legítimas, mientras que las fabricaciones sin procedencia no lo son.',
    },
    references: [
      'Barad, K. (2007). Meeting the Universe Halfway. Duke University Press.',
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
    ],
    relatedExerciseIds: ['loveless-situated-unheard', 'wright-voegelin-critical-record'],
    relatedTermIds: ['apparatus', 'acoulogy', 'ladder-of-claims'],
  },
  {
    id: 'coded-silence',
    term: { en: 'Coded Silence', es: 'Silencio codificado' },
    domain: 'situated',
    definition: {
      en: 'An explicit, documented pause, refusal, redaction, or interval of non-recording inside an archive or score—preserving the fact that something was intentionally left silent rather than lost or empty.',
      es: 'Pausa, rechazo, redacción o intervalo explícitamente documentado de no-grabación dentro de un archivo o partitura, preservando el hecho de que algo quedó en silencio intencionalmente y no por pérdida u olvido.',
    },
    context: {
      en: 'Modeled directly in Cesta’s Listening Scores (`CodedSilence`) and rights/consent workflows so ethical restraint remains visible.',
      es: 'Modelado directamente en las partituras de escucha de Cesta (`CodedSilence`) y en los flujos de consentimiento para mantener visible la contención ética.',
    },
    references: [
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
      'Voegelin, S. (2010). Listening to Noise and Silence. Continuum.',
    ],
    relatedExerciseIds: ['loveless-situated-unheard', 'ihde-focal-fringe'],
    relatedTermIds: ['honest-absence', 'extractive-listening', 'scorescape'],
  },
  {
    id: 'honest-absence',
    term: { en: 'Honest Absence', es: 'Ausencia honesta' },
    domain: 'situated',
    definition: {
      en: 'Declaring plainly what a listener, microphone, extractor, or archive could not hear, measure, or verify—rather than inventing timestamps, species names, or completeness.',
      es: 'Declarar con claridad qué no pudo oír, medir o verificar una persona, un micrófono, un extractor o un archivo, en lugar de inventar fechas, especies o completitud.',
    },
    context: {
      en: 'Guides Cesta’s metadata contract: unconfirmed time zones remain unconfirmed, missing audio stays marked unavailable, and uncertain observations carry the `undetermined` epistemic status.',
      es: 'Guía el contrato de metadatos de Cesta: las zonas horarias sin confirmar permanecen sin confirmar, el audio ausente se declara no disponible y las observaciones inciertas usan el estado «indeterminado».',
    },
    references: ['Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).'],
    relatedExerciseIds: ['loveless-situated-unheard'],
    relatedTermIds: ['coded-silence', 'ladder-of-claims', 'apparatus'],
  },
  {
    id: 'extractive-listening',
    term: { en: 'Extractive Listening', es: 'Escucha extractiva' },
    domain: 'situated',
    definition: {
      en: 'Recording, harvesting, or analyzing the sounds of people, communities, or ecosystems without consent, reciprocity, attribution, or respect for local boundaries and location privacy.',
      es: 'Grabar, recolectar o analizar los sonidos de personas, comunidades o ecosistemas sin consentimiento, reciprocidad, atribución ni respeto por los límites locales y la privacidad de ubicación.',
    },
    context: {
      en: 'Critiqued across Wright (2022) and Loveless et al. (2025); Cesta counters extraction with explicit consent states, blurred/hidden public location policies, and local-first ownership.',
      es: 'Criticada en Wright (2022) y Loveless et al. (2025); Cesta contrarresta la extracción mediante estados explícitos de consentimiento, políticas de privacidad geográfica y propiedad local.',
    },
    references: [
      'Wright, M. P. (2022). Listening After Nature. Bloomsbury.',
      'Loveless, S., et al. (2025). Situated Listening. Routledge.',
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
    ],
    relatedExerciseIds: ['loveless-situated-unheard', 'wright-voegelin-critical-record'],
    relatedTermIds: ['situated-listening', 'coded-silence'],
  },
  {
    id: 'apparatus',
    term: { en: 'Apparatus', es: 'Aparato' },
    domain: 'centaur_machine',
    definition: {
      en: 'The declared technical and material condition of a listening act—microphones, preamps, sample rate, codecs, models, rooms, taxonomies, and known blind spots—that jointly shape what can appear as heard.',
      es: 'La condición técnica y material declarada de un acto de escucha —micrófonos, preamplificadores, frecuencia de muestreo, códecs, modelos, salas, taxonomías y puntos ciegos— que conjuntamente moldean lo que aparece como oído.',
    },
    context: {
      en: 'Draws on Karen Barad’s material-discursive apparatuses: documenting equipment and calibration in Cesta’s Capture Events keeps technical mediation inspectable.',
      es: 'Se apoya en los aparatos material-discursivos de Karen Barad: documentar equipo y calibración en los eventos de captura de Cesta mantiene inspeccionable la mediación técnica.',
    },
    references: [
      'Barad, K. (2007). Meeting the Universe Halfway. Duke University Press.',
      'Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).',
    ],
    relatedExerciseIds: ['wright-voegelin-critical-record', 'loveless-situated-unheard'],
    relatedTermIds: ['acoulogical-realism', 'audile-technique', 'machine-listening'],
  },
  {
    id: 'machine-listening',
    term: { en: 'Machine Listening', es: 'Escucha maquínica' },
    domain: 'centaur_machine',
    definition: {
      en: 'Computational signal analysis, feature extraction, or neural classification applied to audio—an operational process bounded by training data, window size, and thresholds, never equivalent to human embodied hearing.',
      es: 'Análisis computacional de señal, extracción de rasgos o clasificación neuronal aplicada al audio: un proceso operacional acotado por datos de entrenamiento, ventanas y umbrales, nunca equivalente a la audición humana encarnada.',
    },
    context: {
      en: 'Cesta enforces a hard domain invariant: machine-authored Listening Records may emit `measured` or `inferred` statements with full provenance, and are forbidden from claiming `heard`.',
      es: 'Cesta exige un invariante estricto: los registros de escucha de máquina pueden emitir enunciados «medido» o «inferido» con procedencia completa y tienen prohibido declarar «oído».',
    },
    references: ['Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).'],
    relatedExerciseIds: ['krause-niche-audit'],
    relatedTermIds: ['centaur-listening', 'digital-bioacoustics', 'ladder-of-claims'],
  },
  {
    id: 'centaur-listening',
    term: { en: 'Centaur Listening', es: 'Escucha centauro' },
    domain: 'centaur_machine',
    definition: {
      en: 'A collaborative practice in which human listeners and computational agents attend alongside one another while keeping their unequal bodies, permissions, uncertainties, and disagreements transparently distinct.',
      es: 'Práctica colaborativa en la que escuchas humanos y agentes computacionales atienden lado a lado manteniendo visiblemente diferenciados sus cuerpos, permisos, incertidumbres y desacuerdos.',
    },
    context: {
      en: 'Neither human replacement nor seamless fusion: for example, pairing a human field-marker log with an opt-in local BirdNET 2.4 pass and reviewing divergences by ear.',
      es: 'Ni reemplazo humano ni fusión opaca: por ejemplo, combinar un registro humano de marcas en campo con una pasada opt-in local de BirdNET 2.4 y revisar divergencias a oído.',
    },
    references: [
      'Sonic Field Labs. (2026). For Centaur Ears / LISTENING.md Lexicon (CC BY-SA 4.0).',
      'Haupt, A., & Brynjolfsson, E. (2025). Position: AI should not be an imitation game: Centaur evaluations. ICML 2025.',
    ],
    relatedExerciseIds: ['krause-niche-audit', 'wright-voegelin-critical-record'],
    relatedTermIds: ['machine-listening', 'plural-listening', 'ladder-of-claims'],
  },
  {
    id: 'ladder-of-claims',
    term: {
      en: 'Ladder of Claims (Epistemic Status)',
      es: 'Escalera de afirmaciones (estado epistémico)',
    },
    domain: 'centaur_machine',
    definition: {
      en: 'An explicit discipline separating what was directly heard (`heard`), quantitatively measured (`measured`), probabilistically inferred (`inferred`), left uncertain (`undetermined`), contextualized (`context`), or answered (`response`).',
      es: 'Disciplina explícita que separa lo oído directamente («oído»), lo medido cuantitativamente («medido»), lo inferido probabilísticamente («inferido»), lo incierto («indeterminado»), el contexto («contexto») y la respuesta («respuesta»).',
    },
    context: {
      en: 'Prevents fluent summaries or classifier labels from masquerading as direct testimony—built directly into Cesta’s `EpistemicStatus` schema.',
      es: 'Evita que resúmenes fluidos o etiquetas de clasificadores se hagan pasar por testimonio directo; integrada directamente en el esquema `EpistemicStatus` de Cesta.',
    },
    references: ['Sonic Field Labs. (2026). LISTENING.md Lexicon (CC BY-SA 4.0).'],
    relatedExerciseIds: ['chion-three-listening-modes', 'loveless-situated-unheard'],
    relatedTermIds: ['honest-absence', 'machine-listening', 'acoulogical-realism'],
  },
]
