# On-device matching parity fixture

Written by `npm run on-device-parity -w data-pipeline` (see that script). `manifest.json` holds the photos,
the candidate species and each photo's expected top 5 per model space; `<space>.f16` holds every vector
(768 float16 values per row) that the manifest's row numbers point at.

The photos are catalog reference photos (iNaturalist and Wikimedia Commons), downscaled, used here as test fixtures only.
Variants are made from the photo named on the same line.

| File | Species | Variant | Credit |
| --- | --- | --- | --- |
| Serinus_canaria.jpg | Serinus canaria | original | (c) Juan Emilio, some rights reserved (CC BY-SA) (cc-by-sa) |
| Calidris_fuscicollis.jpg | Calidris fuscicollis | original | Stephan Sprinz, via Wikimedia Commons (CC BY 4.0) (cc-by) |
| Anthus_spinoletta.jpg | Anthus spinoletta | original | Zeynel Cebeci, via Wikimedia Commons (CC BY-SA 4.0) (cc-by-sa) |
| Phylloscartes_superciliaris.jpg | Phylloscartes superciliaris | original | (c) Andres Cuervo, some rights reserved (CC BY) (cc-by) |
| Sicalis_luteola.jpg | Sicalis luteola | original | no rights reserved, uploaded by Diego Carús (cc0) |
| Leiothlypis_peregrina.jpg | Leiothlypis peregrina | original | (c) Jerry Oldenettel, some rights reserved (CC BY-SA) (cc-by-sa) |
| Myotis_leibii.jpg | Myotis leibii | original | no rights reserved, uploaded by Kent McFarland (cc0) |
| Mesoplodon_mirus.jpg | Mesoplodon mirus | original | (c) Figure 8 from article: Aguilar de Soto N, Martín V, Silva M, Edler R, Reyes C, Carrillo M, Schiavi A, Morales T, García-Ovide B, Sanchez-Mora A, Garcia-Tavero N, Steiner L, Scheer M, Gockel R, Walker D, Villa E, Szlama P, Eriksson IK, Tejedor M, Perez-Gil, some rights reserved (CC BY) (cc-by) |
| Molossus_sinaloae.jpg | Molossus sinaloae | original | (c) Juan Cruzado Cortés, some rights reserved (CC BY-SA), uploaded by Juan Cruzado Cortés (cc-by-sa) |
| Sciurus_deppei.jpg | Sciurus deppei | original | (c) Amado Demesa, some rights reserved (CC BY-SA), uploaded by Amado Demesa (cc-by-sa) |
| Anolis_oxylophus.jpg | Anolis oxylophus | original | (c) dhfischer, some rights reserved (CC BY), uploaded by dhfischer (cc-by) |
| Hemidactylus_flaviviridis.jpg | Hemidactylus flaviviridis | original | (c) Viral joshi, some rights reserved (CC BY), uploaded by Viral joshi (cc-by) |
| Laemanctus_waltersi.jpg | Laemanctus waltersi | original | (c) Court Harding, some rights reserved (CC BY), uploaded by Court Harding (cc-by) |
| Synodus_poeyi.jpg | Synodus poeyi | original | (c) NOAA Photo Library, some rights reserved (CC BY) (cc-by) |
| Gadus_chalcogrammus.jpg | Gadus chalcogrammus | original | (c) George Berninger Jr., some rights reserved (CC BY-SA) (cc-by-sa) |
| Serranus_tortugarum.jpg | Serranus tortugarum | original | coralreefdreams, via Wikimedia Commons (CC BY 4.0) (cc-by) |
| Oophaga_granulifera.jpg | Oophaga granulifera | original | (c) cello caruso-turiello, some rights reserved (CC BY), uploaded by cello caruso-turiello (cc-by) |
| Craugastor_polyptychus.jpg | Craugastor polyptychus | original | (c) 
Maciej Pabijan, some rights reserved (CC BY-SA) (cc-by-sa) |
| Kinosternon_creaseri.jpg | Kinosternon creaseri | original | (c) Jorge Armín Escalante-Pasos, some rights reserved (CC BY), uploaded by Jorge Armín Escalante-Pasos (cc-by) |
| Pontonides_unciger.jpg | Pontonides unciger | original | (c) Bernard DUPONT, some rights reserved (CC BY-SA) (cc-by-sa) |
| Felimida_clenchi.jpg | Felimida clenchi | original | (c) Pauline Walsh Jacobson, some rights reserved (CC BY), uploaded by Pauline Walsh Jacobson (cc-by) |
| Callistoctopus_macropus.jpg | Callistoctopus macropus | original | (c) Sylvain Le Bris, some rights reserved (CC BY-NC), uploaded by Sylvain Le Bris (cc-by-nc) |
| Oxymeris_crenulata.jpg | Oxymeris crenulata | original | (c) Takaaki Hattori, some rights reserved (CC BY), uploaded by Takaaki Hattori (cc-by) |
| Brissopsis_lyrifera.jpg | Brissopsis lyrifera | original | (c) Bernard Picton, some rights reserved (CC BY), uploaded by Bernard Picton (cc-by) |
| Serinus_canaria.exif-rotated.jpg | Serinus canaria | exif-rotated | (c) Juan Emilio, some rights reserved (CC BY-SA) (cc-by-sa) |
| Myotis_leibii.greyscale.jpg | Myotis leibii | greyscale | no rights reserved, uploaded by Kent McFarland (cc0) |
| Calidris_fuscicollis.heic | Calidris fuscicollis | heic | Stephan Sprinz, via Wikimedia Commons (CC BY 4.0) (cc-by) |
| Anolis_oxylophus.heic | Anolis oxylophus | heic | (c) dhfischer, some rights reserved (CC BY), uploaded by dhfischer (cc-by) |
| Anthus_spinoletta.small-subject.jpg | Anthus spinoletta | small-subject | Zeynel Cebeci, via Wikimedia Commons (CC BY-SA 4.0) (cc-by-sa) |
| Synodus_poeyi.small-subject.jpg | Synodus poeyi | small-subject | (c) NOAA Photo Library, some rights reserved (CC BY) (cc-by) |
