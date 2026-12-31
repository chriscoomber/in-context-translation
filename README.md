# In Context

Snapshot web pages in several languages, mark the text you need translated, and send translators one HTML file that shows every label where users see it.

## Install the extension

1. Run `npm run build` (needs Node 20 or later, nothing to install first). This creates `dist/`.
2. In Chrome or Edge, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose `dist/in-context-extension`. Pin the icon.

Can't install extensions? Open `dist/in-context.html` instead and add files saved with Ctrl+S (⌘S), type "Webpage, Single File". Those leave out web fonts.

## Use it

1. **Snapshot.** Open a page, click the icon, give it a name and a language. Use the same name for the same page in each language.
2. **Mark.** Click **Open project**, then click any text that needs translating. Tick **In all languages** to mark its match everywhere. Text containing `STRING_PLACEHOLDER` is marked for you; click it to clear the mark. Change or add to that string under **Settings**.
3. **Send.** Click **Create translator file** and send the `.html` file.
4. **Get it back.** Drop the translator's saved file onto the project to merge it, then download the CSV.

Below each page there is a space for comments, kept separately for each language. Translators can use it for anything they can't click, such as text in images. Comments travel in the file and appear in the CSV.

Snapshots contain whatever was on screen, including names or account details if you were signed in. Passwords are never captured.

## Limits

- Text inside embedded frames, images, video, and the unselected options of a menu can't be marked. Use a comment instead.
- A menu that closes when it loses focus will close when you open the popup.
- "In all languages" matches by position in the page. If a language has a different layout, the tool tells you what it couldn't match.

## Develop

`npm run build` writes `dist/`. `npm test` builds, then drives the extension, the tool and the translator file in Chromium (run `npm install` and `npx playwright install chromium` first). There are no runtime dependencies.

- `src/core.js`: reading snapshots, finding labels, assembling the file
- `src/app.js`: the project tool and the translator page, which are the same app in two roles
- `src/popup.js`: capturing a page
- `src/settings.js`: which strings mark a label automatically
