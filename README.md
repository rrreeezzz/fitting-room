# Fitting Room for Firefox

A personal Firefox sidebar and a local FASHN VTON 1.5 server for Apple Silicon. One render took about 90 seconds in the M1 benchmark. Both the portrait and the inference stay on your Mac.

## Getting started

Use an Apple Silicon Mac with Metal, Python 3.11 or 3.12 and Firefox 140 or newer. The first run downloads Python dependencies and several gigabytes of model weights. The weights and your images stay out of Git.

From the root of the checkout, run the setup and sample benchmark once.

```sh
zsh phase1.command
```

When the sample finishes, start the local model and leave the terminal open while you shop.

```sh
zsh start.command
```

1. Wait for **Ready**. The first startup generates a private pairing file for this checkout.
2. In Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…** and select `firefox/manifest.json` from this same folder.
3. Open **Fitting Room** from Firefox’s Extensions menu if the sidebar is hidden. On a store page this also starts the picker. Press **Esc** to skip it. Look for **Mac connected**. If Firefox asks for loopback host access, allow access to `127.0.0.1` for the local server.
4. For a first check without personal photos, click the blue shirt in **Try a sample**, then **Try it on**. The first run uses a synthetic person. If you already selected a portrait the sample uses it. You can remove the portrait with **×**.
5. The sidebar displays the progress. You can change tabs and keep shopping. Drag the divider over the preview, or use **Original** and **Try-on**. Choose **Save look** to keep it in the local wardrobe or **Download** to save a JPEG on your Mac.

To stop, press **Control-C** in the launcher window. A Firefox restart removes this temporary add-on. Repeat step 2 after restarting Firefox and restart the launcher only if you stopped it. A signed release would require a separate Mozilla submission. Nothing was submitted.

## Try a store item

- Use **Your photo** for an upright, well-lit portrait of one person. Include your hips for tops and your knees for bottoms or dresses. JPEG and PNG are the simplest options. If the photo is HEIC, export it as a JPEG in Preview.
- On a store page, click the **Fitting Room** extension in the toolbar or press **Option–Shift–G** (⌥⇧G on Mac). Move over the product photo and click when it’s outlined. You can also drag a box to crop the visible part of the page. Press **Esc** or **Cancel selection** to keep your previous garment.
- To choose a different picture on that page, click **Pick from tab** in the sidebar. After navigation or on a fresh page, use the toolbar icon or shortcut again to give Firefox temporary access to that page.
- Check the garment thumbnail and select **Tops**, **Bottoms** or **One-piece**. Click **Try it on** to start the model. Picking a photo alone never starts a render.
- Alternatively, right-click a product photo. Choose **Fitting Room → Try it on** or **Try it on**, depending on how Firefox groups the menu.
- For difficult galleries, right-click the page, choose **Select garment area**, and drag a box around the visible item. Escape cancels. Avoid moving the page mid-selection. Firefox restricts scripts on some pages. You can instead paste a cropped screenshot in the sidebar or drop an image file from Finder.
- The model renders one job at a time. Use **Recent try-ons** to revisit queued jobs. The server keeps completed images in memory for about ten minutes. Reopen the sidebar promptly and save anything you want to keep. A restarted server loses its queue.
- Use the reference photo to check pockets, prints and seams. The preview cannot predict actual fit or sizing.

## Privacy and troubleshooting

The launcher listens on `127.0.0.1:7861` and creates a random token in `firefox/connection.json` with owner-only permissions. Never share that file or upload a copy of the running extension folder. Git ignores that file. If the connection file changes, restart the model and click **Reload** on the temporary add-on in Firefox. The launcher tests both accepted and rejected HTTP requests before printing **Ready**.

The extension can request the selected public product image from its HTTPS host without cookies. Firefox gives the extension temporary access to the active page through the toolbar action, shortcut or right-click menu. The picker runs on demand, looks for images under the pointer and closes after 30 seconds or when you switch tabs. A full tab screenshot, when needed, is cropped in memory. Only the chosen crop is kept. The server receives the two chosen images and model settings. Store links stay in Firefox.

The current portrait and garment, recent job inputs and explicitly saved looks use IndexedDB in this Firefox profile. Recent job records are pruned after 45 minutes while open or on the next launch. **Clear** under Recent try-ons removes those records. The settings button offers **Clear all fitting room data**. This does not cancel submitted jobs, erase separately downloaded JPEGs or clear the standalone benchmark folder. Temporary installations can lose data on removal or restart. Download important looks.

- **Mac offline** — check the Terminal output. Wait for the model to load, then select **Retry**. Check the Firefox host permission for 127.0.0.1. Use the same project folder for both the manifest and launcher.
- **Address already in use** — use the existing Fitting Room server or stop it with Control-C before starting another copy. The benchmark and server share a lock so they cannot load two models at once.
- **Pose not detected** — try a wider crop of one person with arms clear of the torso.
- **Memory pressure** — stop the server. From the project folder try `VTON_ATTN_CHUNK=256 zsh start.command`.

## Source and credits

The Firefox add-on lives in `firefox/`. The Python service in `local_model.py` runs one job at a time. The setup and benchmark code lives in `phase1.py`.

The inference code includes [FASHN VTON 1.5](https://github.com/fashn-AI/fashn-vton-1.5/tree/194a30deb69ebf9acc445a13a8695a0d85aa16ea) under the [Apache 2.0 licence](inference/fashn-vton-1.5/LICENSE) and the [Apple Silicon adapter and samples](https://github.com/shakaibarsalan/tryon/tree/699b8916aedebe16259126e8a99fdd470086a797) under the [MIT licence](inference/mac-tryon/LICENSE). Each dependency has a `REVISION` file. The model weights download separately and are verified against `weights.sha256`.

## Verification

Run the following checks from the prepared project. Node is only needed for development tests. The extension requires no compilation.

```sh
.venv/bin/python -m unittest test_phase1 -v
.venv/bin/python -m unittest discover -s tests -v
node --test tests/extension.test.cjs
zsh start.command --check
```

The Python checks exercise the HTTP handler using an in-memory connection and a stand-in runner. The JavaScript checks exercise the sidebar, toolbar, injected picker and crop fallback with simulated page, browser and storage APIs. The earlier benchmarks ran FASHN on Metal. A live add-on check still requires Firefox and the running launcher.

References include [Firefox active tab access](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/activeTab_permission), [Mozilla's temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/), [FASHN VTON 1.5](https://github.com/fashn-AI/fashn-vton-1.5) and [the Apple Silicon adapter and synthetic inputs](https://github.com/shakaibarsalan/tryon). Personal use only.
