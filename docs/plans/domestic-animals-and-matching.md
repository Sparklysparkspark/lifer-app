# Domestic animals and matching fixes

Four reported problems and one feature (breeds for Domestic Dog and Domestic Cat).

## What was found

1. **German Shepherd filed as Millerbird (Acrocephalus familiaris).** The keyword and file name
   matchers never match a bare epithet or a binomial whose genus differs: they compare whole names
   (keyword equality, whole-phrase file names). Regression tests now pin that. Two real causes:
   - The catalog installed today has no Domestic Dog. It was added in the 2026-12-14 catalog
     additions (`add-missing-species`, pets list), which ship only with the next catalog republish.
     A dog photo therefore has no right answer, and the picture ranking always returns its nearest
     candidate. The identification model's (BioCLIP 2) text vector for each species is
     "a photo of Acrocephalus familiaris." (`compute_id_model_vectors.py`), and BioCLIP ties the
     word "familiaris" to dogs (Canis lupus familiaris). The text half carries 70% of the score, so
     Millerbird, on the US list, wins for dogs. Fixed by the dog being in the catalog (needs the
     republish); nothing to change in code beyond the alias and keyword fixes below.
   - Codes collide with words: Millerbird's eBird code is `miller` and its ABA code `MILL`, and the
     file name matcher matched codes case-insensitively and before names. A file or folder with
     "Miller" or "Mill" in it went to Millerbird.
2. **American Crow named Crested Owl.** Crested Owl's ABA code is `CROW`, and the catalog also has
   `CROW` as one of its aliases (1,603 species carry a bare 4-letter code as an alias). A keyword
   "Crow" matched the alias; a folder "American Crow" matched the code first, which returned before
   the longer common-name match was tried. Purely a code bug, not the picture model.
3. **Car with "Probably in the family Felidae".** The import screens run the not-wildlife check
   (`wildlifeCheck.ts`) and drop the group hint for a photo with no sign of an animal, but
   `GET /captures/:id/suggestions` (Review page alternatives, Correct the ID) never did. The match
   percent is a relative margin, so a toss-up reads about 50%; the group hint is what overstated it.
4. **Dogs and cats.** Felis catus is in the catalog (aliases Cat, Kitten, House Cat). Canis
   familiaris is in the pets list and the next catalog build. Keywords like "Dog" and trinomials
   like "Canis lupus familiaris" did not match either.

## Fixes

- **Codes only as codes.** ABA and eBird codes, and aliases that are bare codes (all capitals,
  2 to 8 characters), match only when written in the code's own case (`CROW`, `amecro`). A
  keyword that names a species by name beats one that only matches a code. In file names, code
  aliases are no longer treated as names. `MATCHER_VERSION` goes to 3 so set-aside photos are
  retried.
- **Pet names.** `pets.ts` gets the plain words people tag pets with (dog, dogs, puppy, cats,
  kitten) and the trinomials (Canis lupus familiaris, Felis silvestris catus), mapped to the
  catalog's scientific name, for keywords. File names map only the trinomials: a bare "dogs"
  folder could be prairie dogs.
- **Honest hints.** `/captures/:id/suggestions` reads the not-wildlife check from what import
  stored (the whole-photo CLIP vector and the detector's animal count) and applies
  `unsureWithoutAnimal`, as the import does. No new model work.
- **Catalog.** Domestic Dog needs the held catalog republish (see next-catalog-republish.md);
  nothing here changes catalog data files. Cleaning code-only aliases out of the catalog is a
  candidate for that republish too; the runtime rule makes it harmless either way.

## Breeds

Opt-in, per species, on the Domestic Dog and Domestic Cat pages only.

- **List.** `packages/shared/src/breeds.ts`: our own list of commonly recognised dog and cat
  breed names (names are facts; no third-party text), plus "Mixed breed", which is offered but
  not counted.
- **Storage** (migration 234): `users.breed_lists text[]` ('dog', 'cat') is the setting;
  `capture_breeds (capture_id, kind, breed)` holds the breeds the user set or confirmed, one per kind, so a photo tagged as both dog and cat keeps both. Breeds never
  touch `species`, `user_species` or life-list counts.
- **Suggestions.** Photos without a breed get one from CLIP zero-shot each time the list is read:
  the stored whole-photo CLIP vector against "a photo of a {breed}, a type of dog." (or cat)
  through the existing text encoder. A clear winner (30% of the reading) is shown as a
  suggestion; otherwise the photo waits under "No breed yet". Never stored, so the GET stays a
  read, and it is plain arithmetic on stored vectors, fast for thousands of photos.
- **Counting.** "X of N breeds photographed" counts only set or confirmed breeds, never Mixed
  breed or a suggestion.
- **API.** `GET /species/:id/breeds` (kind, on/off, each photo's breed, X and N);
  `PUT /species/:id/breeds` (on/off); `PUT /species/:id/breeds/photos` (set, confirm or clear one
  breed on photos of that species).
- **UI.** Species page More menu: "Group photos by breed" (only on those two species). When on:
  the grid groups by breed (shared PhotoGrid groups, collapsible with counts), the section shows
  "X of N breeds photographed", a group with suggestions offers Confirm in its header, and the
  photo menu gets "Set breed", which opens the shared Modal with the breed list in the shared
  Select (type to jump). When off, nothing about breeds shows. Opened from a trip, the trip's
  own grouping wins.
- **Not done (small on purpose):** breeds in sync to the phone or a server, a bulk "Set breed"
  for a selection (group Confirm covers the common case), breed filters elsewhere, breeds in
  exports or file names.

## Unverified

- Real-photo quality of the breed suggestions and of dog matching after the republish: no dog or
  cat photos or catalog vectors were available to test against here.
- The German Shepherd case was diagnosed from code and the catalog backup, not the user's photo.
