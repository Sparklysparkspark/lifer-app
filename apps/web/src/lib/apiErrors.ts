// API errors are { error, code }: `error` is English for a person, `code` a stable reason. The web
// app shows a translation keyed by `code` when the active language has one, and the server's own
// `error` otherwise. In English the server's text always wins: it is the English source, and it
// can name things a generic message can't (a region, a field). The English values in en.json
// under errors.api are what translators translate.
import i18n, { SOURCE_LOCALE } from "../i18n";

/**
 * Every `code` value apps/api/src sends, with its message key. Audit with:
 *   grep -rhoE 'code: ?"[a-z0-9_]+"' apps/api/src packages/core/src --include='*.ts' --exclude='*.test.ts' | sort -u
 */
export const API_ERROR_MESSAGE_KEYS: Readonly<Record<string, string>> = {
  desktop_only: "errors.api.desktop_only",
  file_not_found: "errors.api.file_not_found",
  folder_unavailable: "errors.api.folder_unavailable",
  immich_too_old: "errors.api.immich_too_old",
  immich_unreachable: "errors.api.immich_unreachable",
  inat_send_failed: "errors.api.inat_send_failed",
  inat_sign_in: "errors.api.inat_sign_in",
  inat_unreachable: "errors.api.inat_unreachable",
  invalid_request: "errors.api.invalid_request",
  folder_not_empty: "errors.api.folder_not_empty",
  ignored_folder_unreadable: "errors.api.ignored_folder_unreadable",
  already_library_folder: "errors.api.already_library_folder",
  library_folder_overlap: "errors.api.library_folder_overlap",
  library_folder_unavailable: "errors.api.library_folder_unavailable",
  library_moving: "errors.api.library_moving",
  maybe_on_inaturalist: "errors.api.maybe_on_inaturalist",
  missing_scope: "errors.api.missing_scope",
  mode_off: "errors.api.mode_off",
  model_mismatch: "errors.api.model_mismatch",
  species_outside_wildlife: "errors.api.species_outside_wildlife",
  species_required: "errors.api.species_required",
  version_link_other_mode: "errors.api.version_link_other_mode",
  models_not_ready: "errors.api.models_not_ready",
  no_checklist: "errors.api.no_checklist",
  no_region: "errors.api.no_region",
  no_video_frames: "errors.api.no_video_frames",
  plugin_id_taken: "errors.api.plugin_id_taken",
  not_added: "errors.api.not_added",
  not_computed: "errors.api.not_computed",
  not_found: "errors.api.not_found",
  not_imported_by_key: "errors.api.not_imported_by_key",
  pack_index_unavailable: "errors.api.pack_index_unavailable",
  path_not_allowed: "errors.api.path_not_allowed",
  primary_species: "errors.api.primary_species",
  raw_video: "errors.api.raw_video",
  reorganize_failed: "errors.api.reorganize_failed",
  server_only: "errors.api.server_only",
  storage_move_failed: "errors.api.storage_move_failed",
  undo_expired: "errors.api.undo_expired",
  suggestion_failed: "errors.api.suggestion_failed",
  unavailable: "errors.api.unavailable",
  unknown_species: "errors.api.unknown_species",
  unplayable: "errors.api.unplayable",
  unreadable: "errors.api.unreadable",
  wrong_state: "errors.api.wrong_state",
  version_link_refused: "errors.api.version_link_refused",
  bad_file: "errors.api.bad_file",
  name_taken: "errors.api.name_taken",
  number_taken: "errors.api.number_taken",
  duplicate_number: "errors.api.duplicate_number",
  bad_value: "errors.api.bad_value",
  pick_team: "errors.api.pick_team",
  no_species: "errors.api.no_species",
  not_in_lifer: "errors.api.not_in_lifer",
  drive_missing: "errors.api.drive_missing",
  other_photo: "errors.api.other_photo",
  not_read: "errors.api.not_read",
  not_confirmed: "errors.api.not_confirmed",
  paused: "errors.api.paused",
  publish_unavailable: "errors.api.publish_unavailable",
};

/**
 * The message to show for an API error: the active language's translation of `code` when it has
 * one, else the server's `error` text, else (no text at all) the English message for the code.
 */
export function apiErrorMessage(code: unknown, serverMessage: string | null | undefined, language?: string): string {
  const key = typeof code === "string" ? API_ERROR_MESSAGE_KEYS[code] : undefined;
  const server = serverMessage?.trim() ?? "";
  if (!key) return server;
  const lng = language ?? i18n.resolvedLanguage ?? i18n.language;
  if (lng && lng !== SOURCE_LOCALE) {
    // Only the locale's own string: falling back to English would hide the more specific server text.
    const own = i18n.getResource(lng, "translation", key);
    if (typeof own === "string" && own) return i18n.t(key, { lng });
  }
  return server || i18n.t(key, { lng: SOURCE_LOCALE });
}
