// Common household pets. People photograph them at home anywhere, so they're possible matches
// in every region, not only where wild or feral records put them on the checklist. A name the
// catalog lacks, or a species with no photo yet, is skipped until a catalog update adds it.
export const PET_SCIENTIFIC_NAMES = [
  "Felis catus",
  "Canis familiaris",
  "Oryctolagus cuniculus",
  "Cavia porcellus",
  "Mesocricetus auratus",
  "Phodopus sungorus",
  "Phodopus campbelli",
  "Phodopus roborovskii",
  "Meriones unguiculatus",
  "Chinchilla lanigera",
  "Octodon degus",
  "Mustela furo",
  "Atelerix albiventris",
  "Melopsittacus undulatus",
  "Nymphicus hollandicus",
  "Agapornis roseicollis",
  "Serinus canaria",
  "Taeniopygia guttata",
  "Carassius auratus",
  "Betta splendens",
  "Poecilia reticulata",
  "Ambystoma mexicanum",
  "Pogona vitticeps",
  "Eublepharis macularius",
  "Correlophus ciliatus",
  "Python regius",
  "Pantherophis guttatus",
];

// Words people tag their pets with, as keywords, for the pet's catalog name. Felis catus already
// has Cat, Kitten and House Cat as catalog aliases.
export const PET_KEYWORD_NAMES: Record<string, string> = {
  dog: "Canis familiaris",
  dogs: "Canis familiaris",
  puppy: "Canis familiaris",
  "domestic dog": "Canis familiaris",
  "canis lupus familiaris": "Canis familiaris",
  cats: "Felis catus",
  "felis silvestris catus": "Felis catus",
  "felis domesticus": "Felis catus",
};

// Trinomials and old names in file and folder names. A bare "dogs" folder could be prairie dogs,
// so plain words are for keywords only.
export const PET_FILENAME_NAMES: Record<string, string> = {
  "canis lupus familiaris": "Canis familiaris",
  "felis silvestris catus": "Felis catus",
  "felis domesticus": "Felis catus",
};
