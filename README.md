# ASCII Video Studio (100% Open Source — MIT)

Render any video or live webcam feed into animated ASCII art with the **scatter-to-frame intro**, CRT & RGB color themes, and `.webm` recording.

- **Web Studio (`web/`):** Runs **100% locally in your browser** via HTML5 `<video>` + `<canvas>` — **$0 hosting cost**, zero upload wait even on 100 MB–1 GB+ videos, real synced audio, live webcam mirror, and `.webm` export.
- **Desktop Player (`ascii_player.py`):** Python + OpenCV + Pygame desktop window and terminal ANSI player.
- **Optional API Server (`server.py`):** FastAPI chunked-upload backend if you ever want server-side OpenCV processing.

---

## Deploy Free ($0 Forever) on GitHub Pages

A GitHub Actions workflow is already included at [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml).

1. Create a public GitHub repo and push this folder:
   ```bash
   git init
   git add .
   git commit -m "Initial commit: ASCII Video Studio"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
2. On GitHub, open **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. Your live site will publish at `https://<your-username>.github.io/<your-repo>/` with **$0 hosting cost** and no file-size limits.

*(You can also drag-and-drop or connect the `web/` folder to **Cloudflare Pages** or **Netlify** for free.)*

---

## Run Locally

### Web Studio (Zero dependencies)
```bash
python3 -m http.server 8000 --directory web
```
Open `http://127.0.0.1:8000`.

### Desktop Pygame Player
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python generate_demo.py
python ascii_player.py demo.mp4
```

### Pygame Keyboard Controls
| Key | Action |
| --- | --- |
| `Space` | Pause / Resume |
| `R` | Replay scatter intro & restart |
| `G` | Cycle theme (Green / Amber / White / Video Color) |
| `H` | Toggle bottom HUD |
| `Left` / `Right` | Seek -2s / +2s |
| `Up` / `Down` | Adjust playback speed |
| `Q` / `Esc` | Quit |
