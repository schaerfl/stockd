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
    version: '0.5.0',
    date: '2026-12-25',
    en: [
      'Scan barcodes with the camera to put groceries into stock, take them out when they are used up, or add them to a list',
      'Stockd looks up new products in Open Food Facts and remembers what you call them for the whole household',
      'Grams and kilos, and millilitres and litres, now add up correctly in your stock: 1 kg plus 500 g is 1.5 kg',
    ],
    de: [
      'Scanne Barcodes mit der Kamera: Einkäufe in den Vorrat räumen, Verbrauchtes austragen oder etwas auf die Liste setzen',
      'Neue Produkte schlägt Stockd bei Open Food Facts nach und merkt sich für den ganzen Haushalt, wie ihr sie nennt',
      'Gramm und Kilo sowie Milliliter und Liter werden im Vorrat jetzt richtig zusammengezählt: 1 kg plus 500 g sind 1,5 kg',
    ],
  },
  {
    version: '0.4.0',
    date: '2026-12-25',
    en: [
      'Lists can follow the aisles of your store: assign a store to a list, then tap “Arrange aisles” on the list',
      'If a list belongs to several stores, tap the one you are in and the categories line up for it',
    ],
    de: [
      'Listen können sich nach den Gängen in deinem Geschäft richten: Ordne der Liste ein Geschäft zu und tippe in der Liste auf „Gänge sortieren“',
      'Gehört eine Liste zu mehreren Geschäften, tippe auf das, in dem du gerade bist, und die Kategorien stehen passend dazu',
    ],
  },
  {
    version: '0.3.0',
    date: '2026-12-25',
    en: [
      'Stock items can have a best-before date: tap an item in your stock to set it',
      'The new Expiring filter shows what to use first, and the home screen tells you when something expires within a week',
      'Buying more of an item keeps the date of the older pack, and using it up clears the date',
    ],
    de: [
      'Artikel im Vorrat können ein Haltbarkeitsdatum haben: Tippe im Vorrat auf einen Artikel, um es einzutragen',
      'Der neue Filter „Läuft ab“ zeigt, was zuerst verbraucht werden sollte, und die Startseite meldet, wenn etwas innerhalb einer Woche abläuft',
      'Kaufst du nach, bleibt das Datum der älteren Packung stehen, und ist ein Artikel aufgebraucht, verschwindet es',
    ],
  },
  {
    version: '0.2.0',
    date: '2026-12-25',
    en: [
      'Paste a link to a recipe, or its ingredients, and put what you need on a list: open a list, tap the plus and choose Recipe',
      'Recipe amounts adjust to the number of servings, and things you already have in stock start out unticked',
      'On phones where Stockd is installed, some browsers can share a recipe page straight to the app',
    ],
    de: [
      'Füge den Link zu einem Rezept oder seine Zutaten ein und setze, was du brauchst, auf eine Liste: Liste öffnen, auf das Plus tippen und Rezept wählen',
      'Die Mengen passen sich der Zahl der Portionen an, und was du schon im Vorrat hast, ist anfangs nicht angehakt',
      'Auf Handys, auf denen Stockd installiert ist, können manche Browser eine Rezeptseite direkt mit der App teilen',
    ],
  },
  {
    version: '0.1.4',
    date: '2026-12-09',
    en: [
      'If the only admin of a household deletes their account, another member now keeps admin access so the household is never left without one',
      'Very large quantities and receipt totals are now capped at the highest value the app can store instead of causing an error',
    ],
    de: [
      'Wenn der einzige Administrator eines Haushalts sein Konto löscht, behält nun ein anderes Mitglied Administratorrechte, sodass der Haushalt nie ohne Administrator dasteht',
      'Sehr große Mengen und Kassenbon-Summen werden jetzt auf den höchsten speicherbaren Wert begrenzt, statt einen Fehler auszulösen',
    ],
  },
  {
    version: '0.1.3',
    date: '2026-12-06',
    en: ['The app has a refreshed set of icons for navigation, actions, and categories'],
    de: ['Die App hat neue Symbole für Navigation, Aktionen und Kategorien'],
  },
  {
    version: '0.1.2',
    date: '2026-12-03',
    en: [
      'Changing your password can sign you out on all your other devices, switched on by default',
      'A two-factor code can only be used once, and setting up two-factor again no longer turns it off',
      'Passwords are stored exactly as you type them, including special characters',
      'Checking off or unchecking an item only changes your stock when the item actually changes state',
      'Live updates stop for devices that were signed out or removed from the household',
      'Several errors now show a clear message instead of a generic failure',
      'Scanning a receipt photo reads its items again',
      'Running low now uses the minimum you set for an item',
    ],
    de: [
      'Beim Ändern des Passworts kannst du dich auf allen anderen Geräten abmelden, standardmäßig eingeschaltet',
      'Ein Zwei-Faktor-Code gilt nur einmal, und eine erneute Einrichtung schaltet die Zwei-Faktor-Anmeldung nicht mehr aus',
      'Passwörter werden genau so gespeichert, wie du sie eingibst, auch mit Sonderzeichen',
      'Abhaken oder Zurücksetzen eines Artikels ändert den Vorrat nur, wenn sich sein Zustand wirklich ändert',
      'Abgemeldete oder aus dem Haushalt entfernte Geräte erhalten keine Live-Updates mehr',
      'Mehrere Fehler zeigen jetzt eine klare Meldung statt eines allgemeinen Fehlers',
      'Beim Scannen eines Kassenbons werden die Artikel wieder erkannt',
      '„Geht zur Neige“ berücksichtigt jetzt das Minimum, das du für einen Artikel festlegst',
    ],
  },
  {
    version: '0.1.1',
    date: '2026-09-23',
    en: [
      'The screen title no longer sits flush against the status bar',
      'Sheets stay above the on-screen keyboard, and closing one puts the keyboard away',
      'Adding the first item to an empty list opens the form straight away',
      'Adding an item from the form takes you back to the list',
    ],
    de: [
      'Der Seitentitel klebt nicht mehr an der Statusleiste',
      'Eingabefenster bleiben über der Tastatur, und beim Schließen verschwindet sie',
      'Der erste Artikel einer leeren Liste öffnet direkt das Formular',
      'Nach dem Hinzufügen über das Formular geht es zurück zur Liste',
    ],
  },
  {
    version: '0.1.0',
    date: '2026-09-23',
    en: [
      'Shopping lists you share with your household, grouped by category or by store',
      'A stock overview that flags what is running low and puts it back on a list in one tap',
      'A searchable item catalogue, shopping templates and receipt scanning',
      'A new look across the whole app, in light and dark mode, with a floating tab bar',
      'Deleting an item, list, template or stock entry can be undone for five seconds',
      'Optional two-factor authentication on your account',
    ],
    de: [
      'Einkaufslisten, die du mit deinem Haushalt teilst, nach Kategorie oder Geschäft gruppiert',
      'Eine Vorratsübersicht, die knappe Artikel hervorhebt und mit einem Tipp wieder auf eine Liste setzt',
      'Ein durchsuchbarer Artikelkatalog, Einkaufsvorlagen und das Scannen von Kassenbons',
      'Ein neues Aussehen in der ganzen App, hell und dunkel, mit schwebender Tab-Leiste',
      'Das Löschen von Artikeln, Listen, Vorlagen und Vorratseinträgen lässt sich fünf Sekunden lang rückgängig machen',
      'Optionale Zwei-Faktor-Authentifizierung für dein Konto',
    ],
  },
];

export const CURRENT_VERSION = CHANGELOG[0]?.version ?? '0.0.0';
