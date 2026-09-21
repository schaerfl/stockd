// The changelog is the app's version source of truth: CHANGELOG[0].version is
// the running version, and the modal in components/ChangelogModal.tsx shows
// every entry newer than the one a user last dismissed.
//
// To add a release:
//   1. Prepend a new entry — newest first, the array is never re-sorted.
//   2. Bump `version` in package.json to the same string.
//   3. Write `en` and `de` bullets of equal length, in plain user-facing
//      language: what changed for the person using the app, not which files
//      moved. No internal identifiers, no file paths, no issue numbers.
//
// lib/changelog.test.ts enforces ordering, version uniqueness, en/de parity
// and the package.json match, so a malformed entry fails `bun test`.

export type ChangelogEntry = {
  /** MAJOR.MINOR.PATCH, numeric parts only. Matches package.json `version`. */
  version: string;
  /** ISO date, YYYY-MM-DD. */
  date: string;
  /** User-facing bullets, English. One sentence each, no trailing period. */
  en: string[];
  /** The same bullets in German. Must have the same length as `en`. */
  de: string[];
};

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '1.6.0',
    date: '2026-09-22',
    en: [
      'Fresh new look across the whole app, in light and dark mode, with a new typeface and icons',
      'The tab bar now floats above the content and smoothly slides to the tab you open',
      'Cleaner stock overview: items running low come first, and filters show only low or auto-refilled items',
      'Items running low can be put on a shopping list with one tap, or all at once, topped up to their target amount',
      'The item catalogue is now one searchable list with category chips instead of a grid',
      'Deleting a list has moved into "Edit list"',
      'The two-factor code now has one box per digit',
    ],
    de: [
      'Neues Aussehen in der ganzen App, hell und dunkel, mit neuer Schrift und neuen Symbolen',
      'Die Tab-Leiste schwebt jetzt über dem Inhalt und gleitet sanft zum geöffneten Tab',
      'Übersichtlicherer Vorrat: knappe Artikel stehen zuerst, und Filter zeigen nur knappe oder automatisch aufgefüllte Artikel',
      'Knappe Artikel lassen sich mit einem Tipp oder alle auf einmal auf eine Einkaufsliste setzen, aufgefüllt bis zur Zielmenge',
      'Der Artikelkatalog ist jetzt eine durchsuchbare Liste mit Kategorie-Chips statt eines Rasters',
      'Das Löschen einer Liste befindet sich jetzt unter „Liste bearbeiten“',
      'Der Zwei-Faktor-Code hat jetzt ein Feld pro Ziffer',
    ],
  },
  {
    version: '1.5.0',
    date: '2026-09-21',
    en: [
      'Deleting your account now works even if you have scanned receipts',
      'Invite links now take you straight into the household after signing up or signing in',
      'The "All done!" message no longer pops up when you simply open a list that is already complete',
      'Changes to stock, templates, categories, stores and household settings now show up on other devices right away',
      'Two-factor sign-in is now protected against code guessing',
      'Dates on the home screen follow the app language',
      'Removed the "Share with" section when creating a list — lists are always shared with the whole household',
      'Error messages now appear in your language, and the app works better with a keyboard and screen readers',
    ],
    de: [
      'Das Löschen deines Kontos klappt jetzt auch, wenn du Kassenbons gescannt hast',
      'Einladungslinks bringen dich nach Registrierung oder Anmeldung jetzt direkt in den Haushalt',
      'Die Meldung „Alles erledigt!“ erscheint nicht mehr, wenn du eine bereits erledigte Liste nur öffnest',
      'Änderungen an Vorrat, Vorlagen, Kategorien, Läden und Haushaltseinstellungen erscheinen jetzt sofort auf anderen Geräten',
      'Die Anmeldung mit Zwei-Faktor-Code ist jetzt gegen das Erraten von Codes geschützt',
      'Datumsangaben auf der Startseite folgen der App-Sprache',
      'Der Abschnitt „Teilen mit“ beim Erstellen einer Liste wurde entfernt — Listen gelten immer für den ganzen Haushalt',
      'Fehlermeldungen erscheinen jetzt in deiner Sprache, und die App lässt sich besser mit Tastatur und Screenreader bedienen',
    ],
  },
  {
    version: '1.4.0',
    date: '2026-09-21',
    en: [
      'Press and hold a list or an item, then drag it to change the order',
      'Tap a Quick add item on the home screen to put it on one of your lists',
      'Adding something now always happens through the round green button in the bottom corner, on every screen',
      'Changes to quantities and new items now show up on other devices right away',
      'Small fixes: row dividers are back, the swipe-to-delete button speaks your language, and counts like "1 list" read correctly',
    ],
    de: [
      'Halte eine Liste oder einen Artikel gedrückt und ziehe ihn, um die Reihenfolge zu ändern',
      'Tippe auf der Startseite auf einen Artikel unter „Schnell hinzufügen“, um ihn auf eine deiner Listen zu setzen',
      'Hinzufügen geht jetzt überall über den runden grünen Knopf unten in der Ecke',
      'Geänderte Mengen und neue Artikel erscheinen jetzt sofort auch auf anderen Geräten',
      'Kleine Korrekturen: Trennlinien zwischen Zeilen sind zurück, der Löschen-Knopf beim Wischen ist übersetzt und Angaben wie „1 Liste“ stimmen jetzt',
    ],
  },
  {
    version: '1.3.0',
    date: '2026-08-06',
    en: [
      'Stock items can now refill themselves — set a minimum and Stockd adds them to your chosen list when you run low',
    ],
    de: [
      'Vorräte füllen sich jetzt von selbst nach — setze ein Minimum und Stockd packt den Artikel auf deine gewählte Liste, sobald er knapp wird',
    ],
  },
  {
    version: '1.2.0',
    date: '2026-08-06',
    en: [
      'Search now tolerates typos and accents and orders results by how well they match',
    ],
    de: [
      'Die Suche verzeiht jetzt Tippfehler und Akzente und sortiert Treffer nach Übereinstimmung',
    ],
  },
  {
    version: '1.1.1',
    date: '2026-08-06',
    en: [
      'Deleting an article now also removes it from your stock and from any active list',
      'Ticking an item off a list updates the stock straight away instead of after a delay',
    ],
    de: [
      'Beim Löschen eines Artikels wird er jetzt auch aus dem Vorrat und von allen aktiven Listen entfernt',
      'Das Abhaken eines Artikels aktualisiert den Vorrat sofort statt erst nach einiger Zeit',
    ],
  },
  {
    version: '1.1.0',
    date: '2026-08-06',
    en: [
      'Deleting an item, list, template or stock entry can now be undone for five seconds',
      'Item search in "Add item" tolerates typos and ignores accents',
      'Creating a new item fills in the category from your purchase history',
      'A "what\'s new" note appears once after each update',
    ],
    de: [
      'Das Löschen von Artikeln, Listen, Vorlagen und Vorratseinträgen lässt sich fünf Sekunden lang rückgängig machen',
      'Die Artikelsuche unter „Artikel hinzufügen" verzeiht Tippfehler und ignoriert Akzente',
      'Beim Anlegen eines neuen Artikels wird die Kategorie aus dem Einkaufsverlauf übernommen',
      'Nach jedem Update erscheint einmalig ein Hinweis „Was ist neu"',
    ],
  },
];

export const CURRENT_VERSION = CHANGELOG[0]?.version ?? '0.0.0';
