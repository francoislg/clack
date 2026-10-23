export const GOOGLE_DICTIONARY = {
  en: {
    "feature.docs": "Google Docs (read)",
    "label.search_drive": "Searching Google Drive for {query|files}",
    "label.read_doc": "Reading Google Doc {doc}",
    "feature.calendar": "Google Calendar (read)",
    "feature.calendar_edit": "Google Calendar (edit)",
    "label.list_calendars": "Listing Google calendars",
    "label.search_calendar": "Searching Google Calendar for {query|events}",
    "label.get_event": "Reading calendar event {eventId}",
    "label.find_free_time": "Finding {durationMinutes|…}-minute free slots",
    "label.create_event": "Creating calendar event {title}",
    "label.update_event": "Updating calendar event {title|eventId}",
    "label.delete_event": "Deleting calendar event {eventId}",
    "owner.empty_domain":
      "The google plugin is enabled but `workspaceDomain` is empty in data/plugins/google/config.json, so it stays off.",
    "owner.invalid_config":
      "data/plugins/google/config.json is invalid, so the google plugin keeps its loaded config: {error}",
    "owner.load_failed":
      "The google plugin could not load data/plugins/google/config.json and stays off: {error}",
    "owner.reload_failed":
      "The google plugin could not reload data/plugins/google/config.json: {error}",
    "owner.registration_refused": "The google plugin could not register its {what}: {error}",
    "what.provider": "Google connection provider",
    "what.feature": "Google Docs connection feature",
    "what.ref_kind": "Google Docs link reference",
    "what.calendar_feature": "Google Calendar read connection feature",
    "what.calendar_edit_feature": "Google Calendar edit connection feature",
  },
  fr: {
    "feature.docs": "Google Docs (lecture)",
    "label.search_drive": "Recherche dans Google Drive : {query|fichiers}",
    "label.read_doc": "Lecture du document Google {doc}",
    "feature.calendar": "Google Agenda (lecture)",
    "feature.calendar_edit": "Google Agenda (modification)",
    "label.list_calendars": "Liste des agendas Google",
    "label.search_calendar": "Recherche dans Google Agenda : {query|événements}",
    "label.get_event": "Lecture de l'événement {eventId}",
    "label.find_free_time": "Recherche de créneaux libres de {durationMinutes|…} minutes",
    "label.create_event": "Création de l'événement {title}",
    "label.update_event": "Modification de l'événement {title|eventId}",
    "label.delete_event": "Suppression de l'événement {eventId}",
    "owner.empty_domain":
      "Le plugin google est activé, mais `workspaceDomain` est vide dans data/plugins/google/config.json : il reste désactivé.",
    "owner.invalid_config":
      "data/plugins/google/config.json est invalide : le plugin google garde la configuration chargée. {error}",
    "owner.load_failed":
      "Le plugin google n'a pas pu charger data/plugins/google/config.json et reste désactivé : {error}",
    "owner.reload_failed":
      "Le plugin google n'a pas pu recharger data/plugins/google/config.json : {error}",
    "owner.registration_refused": "Le plugin google n'a pas pu enregistrer {what} : {error}",
    "what.provider": "le fournisseur de connexion Google",
    "what.feature": "la fonctionnalité de connexion Google Docs",
    "what.ref_kind": "la référence de lien Google Docs",
    "what.calendar_feature": "la fonctionnalité de connexion Google Agenda (lecture)",
    "what.calendar_edit_feature": "la fonctionnalité de connexion Google Agenda (modification)",
  },
};
