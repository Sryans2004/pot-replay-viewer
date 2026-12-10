'use strict';
// Original body-type silhouettes (24x24, facing right). Drawn by hand for this viewer: no game art is used or extracted.
const BODY = {
  theropod: 'M0.5 9.5 L7 9.5 C8.5 6.5 12.5 5.8 15.5 7.3 L17.5 5.6 C19.5 4.8 22 5.4 23.3 7.4 L23.3 10 L20.8 10.8 L21.8 12.2 L18.8 12.6 L17 11.6 C16.6 13.8 15.8 15 14.6 16.2 L15.6 21 L12 21 L11.2 17.2 L9.6 17.6 L9.6 21 L6 21 L7.2 15.2 C4.6 14.4 2.4 12.4 0.5 9.5 Z M17.2 12.6 L16.4 14.6 L18.2 13.6 Z',
  spino: 'M1 11.5 L7.6 10.6 L8.4 5.4 L10.4 8.6 L12.4 3.8 L14.2 8.4 L16 6.6 C18 6.2 20.2 6.6 21.4 7.6 L23.4 8.4 L23.4 10.4 L20.4 10.8 L21 12.2 L17.2 12.2 C16.4 14.2 15.8 15 15 16 L15.6 21 L12 21 L11.4 16.8 L9.6 17.2 L9.6 21 L6.2 21 L7.2 15.2 C4.4 14.6 2.4 13.4 1 11.5 Z',
  raptor: 'M0.8 12.4 L8.2 11.2 C8.8 8.6 11.8 7.8 13.8 9 L15.8 7.4 C18 6.4 20.2 6.8 22.4 8.4 L23 10.2 L19.6 10.6 L17.8 11.8 L16.2 14.4 L17.8 17.2 L19.6 19.6 L16.8 20 L14.4 17.4 L13 15.2 L11.4 15.4 L11.8 20.4 L9 20.8 L8.4 14.8 L4 13.6 Z',
  sauropod: 'M0.6 15.4 L6.8 12.6 C8.8 10.6 13.8 10.4 15.4 12.4 L16.6 6.6 L18.4 3.4 C19.4 2.4 21.8 2.6 22.4 4.2 L22.4 5.4 L20.6 5.6 L19.8 9.4 L18.8 14.6 L19.4 21 L16.6 21 L15.6 16.6 L13 16.6 L13 21 L10.4 21 L10 16.8 L8 17 L7.6 21 L4.8 21 L5.4 16 Z',
  ceratopsian: 'M1.4 11.6 C2.4 9.2 6 8.4 9.4 8.6 L13.2 8.8 L13.8 5.4 C14.6 2.4 17.6 1.8 19 3.6 L19.4 8.8 L21.8 8.8 L23.4 10.6 L22.6 12.6 L19.8 12.6 L18.6 14.2 L18.6 21 L15.4 21 L14.6 16.8 L9.4 16.8 L8.6 21 L5.4 21 L6 15.6 C3.6 15 2 13.6 1.4 11.6 Z M19.4 6 L22.4 2.8 L21.2 7.8 Z M22.6 9.2 L23.6 6 L21.6 8.8 Z',
  dome: 'M1.4 11.6 L8.2 10.6 C9.2 8.6 11 8 12.6 8.4 L14 7.2 C14 4.4 15.8 2.8 18 3 C20.2 3.2 21.4 5 21.2 7 L22.6 8.4 L22.6 10 L19.8 10.2 L18 12 L16.4 14.6 L17.6 20.8 L14.4 21 L13 15.6 L11.2 15.6 L11.8 20.8 L8.6 21 L8 15 L3.6 13.8 Z',
  ankylo: 'M2.4 13.6 L5.6 12.4 C6.6 10 8.6 9.2 12.2 9.2 C16 9.2 18.2 10 19.2 11.8 L21.8 12.6 L23.2 13.8 L21.2 15.2 L19.6 15 L19.4 21 L16.4 21 L15.6 16.6 L9.2 16.6 L8.4 21 L5.4 21 L5.8 16 L3.8 15.4 Z M0.4 11.4 a2.3 2.3 0 1 0 4.6 0 a2.3 2.3 0 1 0 -4.6 0 Z M8.2 9.4 L9.4 6.2 L10.8 9.2 Z M11.8 9.2 L13.2 5.8 L14.6 9.2 Z M15.2 9.6 L16.6 6.6 L17.8 10 Z',
  stego: 'M2.4 16 L0.8 13.8 L4.2 14 C4.8 11.8 7.4 10.4 11.4 10.4 C15.2 10.4 17.4 11.6 18.6 13.4 L21 14.4 L23.4 15.6 L21 17 L19 16.4 L18.6 21 L15.6 21 L15 17.4 L8.8 17.4 L8.2 21 L5.2 21 L5.6 17 Z M6 10.6 L7.4 5.8 L9.2 10.2 Z M9.4 10.2 L11.4 4.4 L13.2 10.2 Z M13.4 10.4 L15.4 5.6 L16.8 11 Z M0.4 11.4 L2.6 12.8 L1 14 Z',
  hadro: 'M0.6 13.2 L7.4 11 C9 8.8 12 8.2 14.2 9.4 L15.4 6.6 C16.2 4.6 18.8 3.8 20.6 5 L23.2 6.2 L23.2 8.6 L20.4 8.8 L19.4 11.4 L18.2 14 L18.4 21 L15 21 L14.4 16 L11.4 16 L11 21 L7.8 21 L8.2 15 L3.8 15 Z',
  ornitho: 'M0.8 11.2 L8.6 10.6 C9.6 8.8 11.4 8.4 12.8 9 L14.8 4.8 L16.2 2.8 C17.2 2 19.4 2.2 20.2 3.4 L22.8 4.4 L20.4 5.4 L18.4 6.4 L16.8 10 L15.8 13.6 L16.8 21 L14.4 21 L13 15.6 L11.8 15.6 L11.2 21 L8.8 21 L9.6 14.4 L3.8 12.8 Z',
  ptero: 'M12 1.8 L13.2 6.8 L23.2 3.4 L18 9.6 L13.6 10.6 L13 15.2 L12.6 21.8 L12 19.6 L11.4 21.8 L11 15.2 L10.4 10.6 L6 9.6 L0.8 3.4 L10.8 6.8 Z',
  croc: 'M0.4 16 L5.2 14.6 L9.4 13.2 C11.2 12.2 14 12.2 15.4 13 L19.2 12.4 L23.6 13.4 L23.6 15.6 L19.4 16.6 L16.2 17.2 L16.8 20.6 L14.2 20.6 L13.6 17.6 L9.2 17.6 L8.6 20.6 L6 20.6 L6.2 16.8 Z M6.2 13 L7 11.2 L8.2 13 Z M9.6 12.6 L10.6 10.6 L11.8 12.4 Z M13 12.4 L14 10.8 L15 12.6 Z',
  marine: 'M0.8 11.6 L5.2 8.2 L7.8 11.2 C11 8 16 8.2 19 10.4 L23.2 11.4 L23.2 13.2 L19 13.8 C16.2 16.4 11 16.6 8 13.8 L5.2 16 Z M10.4 14.6 L8.2 20.2 L13.2 15.6 Z M12.4 9.2 L14.4 5.6 L15.8 9.6 Z',
};
const RULES = [
  ['ptero', /hatzegopteryx|thalassodromeus|rhamphorhynchus|pteranodon|quetzalcoatlus|dimorphodon|tapejara|tupandactylus|anhanguera|pterodactylus|nyctosaurus|istiodactylus|dsungaripterus|pterosaur/i],
  ['marine', /tylosaurus|eurhinosaurus|mosasaurus|kronosaurus|liopleurodon|plesiosaurus|elasmosaurus|ichthyosaurus|dunkleosteus|megalodon|basilosaurus|ophthalmosaurus|shonisaurus|pliosaurus|nothosaurus|thalassomedon|leedsichthys|helicoprion|archelon/i],
  ['croc', /sarcosuchus|megalania|deinosuchus|purussaurus|kaprosuchus|baurusuchus|varanus|crocodil/i],
  ['spino', /spinosaurus|suchomimus|baryonyx|concavenator|ouranosaurus|irritator|ichthyovenator/i],
  ['raptor', /deinonychus|utahraptor|latenivenatrix|microraptor|achillobator|dakotaraptor|velociraptor|troodon|dromaeosaurus|saurornitholestes|austroraptor|bambiraptor|raptor/i],
  ['sauropod', /amargasaurus|diplodocus|brachiosaurus|apatosaurus|sauroposeidon|camarasaurus|dreadnoughtus|alamosaurus|nigersaurus|argentinosaurus|patagotitan|mamenchisaurus|rebbachisaurus|giraffatitan|saltasaurus|titanosaur/i],
  ['ceratopsian', /triceratops|styracosaurus|pachyrhinosaurus|zuniceratops|centrosaurus|chasmosaurus|kosmoceratops|einiosaurus|regaliceratops|nasutoceratops|utahceratops|pentaceratops|sinoceratops|protoceratops|torosaurus|albertaceratops|medusaceratops/i],
  ['dome', /pachycephalosaurus|stegoceras|stygimoloch|dracorex|prenocephale/i],
  ['ankylo', /ankylosaurus|anodontosaurus|euoplocephalus|nodosaurus|sauropelta|gastonia|edmontonia|scolosaurus|panoplosaurus|saichania|tarchia|talarurus/i],
  ['stego', /stegosaurus|kentrosaurus|miragaia|wuerhosaurus|tuojiangosaurus|gigantspinosaurus/i],
  ['hadro', /camptosaurus|iguanodon|edmontosaurus|parasaurolophus|corythosaurus|lambeosaurus|maiasaura|barsboldia|olorotitan|hadrosaurus|shantungosaurus|tenontosaurus|dryosaurus|hypsilophodon|psittacosaurus|gryposaurus|kritosaurus|saurolophus|charonosaurus|amurosaurus/i],
  ['ornitho', /struthiomimus|deinocheirus|gallimimus|ornithomimus|dromiceiomimus|compsognathus|dilong|ornitholestes|therizinosaurus|segnosaurus|oviraptor|citipati|caudipteryx|beipiaosaurus/i],
  ['theropod', /tyrannosaurus|tyrannotitan|giganotosaurus|carcharodontosaurus|allosaurus|acrocanthosaurus|daspletosaurus|pycnonemosaurus|ceratosaurus|metriacanthosaurus|torvosaurus|dilophosaurus|albertosaurus|gorgosaurus|herrerasaurus|eoraptor|coelophysis|majungasaurus|saurophaganax|tarbosaurus|yutyrannus|carnotaurus|sinraptor|lythronax|cryolophosaurus|rex/i],
];
const TYPE_NAME = { theropod: 'Big theropod', spino: 'Spinosaur (sail/snout)', raptor: 'Raptor', sauropod: 'Sauropod', ceratopsian: 'Ceratopsian', dome: 'Dome-head', ankylo: 'Club-tail armor', stego: 'Plated stego', hadro: 'Hadrosaur / duck-bill', ornitho: 'Ostrich-mimic', ptero: 'Pterosaur', croc: 'Croc / lizard', marine: 'Marine reptile' };
const _t = {};
function bodyType(species) { const s = species || ''; if (_t[s]) return _t[s]; for (const [k, re] of RULES) if (re.test(s)) return (_t[s] = k); return (_t[s] = 'hadro'); }
const _p = {};
function bodyPath(type) { return _p[type] || (_p[type] = new Path2D(BODY[type])); }
function iconSvg(species, color) { const t = bodyType(species); return '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="' + (color || 'currentColor') + '" d="' + BODY[t] + '"/></svg>'; }
globalThis.PotIcons = { BODY, TYPE_NAME, bodyType, bodyPath, iconSvg };
