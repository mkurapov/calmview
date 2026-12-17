# Calmview

See your software architecture next to the code. Calmview previews [FINOS CALM](https://calm.finos.org/) architecture models (`*.architecture.json`) as an interactive map you can open up, level by level, and step through flow by flow.

## Use it

Open a `*.architecture.json` file and click the preview button in the editor's title bar, or run **Calmview: Open Preview to the Side**.

- **Live.** The map redraws as you edit and stays where you are. While the JSON is broken it keeps the last good drawing and says which line is wrong.
- **To the code.** A part's source paths open in your workspace. If the files aren't there, they open in the repository on the web.
- **Where am I?** With a source file open, the status bar names the part it belongs to. Click it to see that part on the map.
- **What does my branch touch?** Parts with files changed since your branch left the main one are marked on the map, and their details list the files. Turn the marks off with **Changes** in the map's toolbar.
- **To the JSON and back.** "Reveal in model" in the details puts the cursor on that part, connection or step. **Calmview: Show in Preview** in the editor does the reverse.
- **Other models.** "Open its architecture" opens the model a part links to.
- **Problems.** Broken references, missing source paths and other mistakes show in the Problems panel, with the model's open questions.
- **Share.** **Calmview: Export to HTML…** saves the map as one web page that works anywhere, for everyone or for one audience view. Or right-click the map and choose **Copy Link to This View**, then paste it after the URL of the published page.

It also opens the `*.changes.json` files Calmview writes to show what changed between two points in time.

## Models kept apart from their code

If a model describes another repository, Calmview looks for a checkout of it among your open folders and the folders beside them. If yours is somewhere else, say where in your settings:

```json
"calmview.repositories": {
  "https://github.com/me/app": "~/code/app"
}
```

Nothing is sent anywhere: the preview makes no network calls.

## Work on it

The viewer and the checks come from the rest of the repository, so copy them in first, and again after changing them:

```bash
node vscode/build.mjs
code --extensionDevelopmentPath="$PWD/vscode"
```

`npm run package` in `vscode/` writes a `.vsix`. The tests for its JSON handling run with the rest: `node --test dev/*.test.mjs`.
