# AI test prompts

Run these against the real models (`LLM_PROVIDER=omniroute,groq`, the default; the AI log names the model that answered after a fallback) after any change to `services/ai/graph/prompt.js`, `graph/tools.js` or `utils/llm.js`. Use a **new, empty project** for each prompt unless it says otherwise.

For every prompt, also check:
- Credits drop by exactly `AI_CREDIT_COST` (10), in the top bar, `GET /api/me` and Mongo.
- The chat shows a badge for every write and the explorer updates without a manual refresh.
- No duplicate files (the file service would return `409 DUPLICATE_NAME`; the model should recover by reading the tree).
- The run ends with a `done` event and a short summary message, not an `AI_STEP_LIMIT` error.

| # | Prompt | Pass when |
|---|---|---|
| 1 | Build a digital clock using HTML, CSS and JS. | `index.html`, `style.css` and `script.js` at the root; the Preview shows a ticking clock. |
| 2 | Create a todo app with add, complete and delete, saved in local storage. | Works in the Preview, and items survive adding more (storage is in memory in the sandboxed preview, so they don't survive a preview reload). |
| 3 | Make a calculator with a grid of buttons and keyboard support. | All four operations work; pressing keys updates the display. |
| 4 | Build a landing page for a coffee shop with a hero, menu and contact section. Put the CSS in a css folder and the JS in a js folder. | A `css/` and a `js/` folder are created **before** their files; `index.html` links `css/…` and `js/…`; the Preview loads both. |
| 5 | Create a React counter app with Vite. | `package.json` (with `vite`, `react`, `react-dom`), `index.html`, `src/main.jsx`, `src/App.jsx`. The Preview shows the "needs a dev server" hint. In the terminal, `npm install && npm run dev` serves it on your machine. |
| 6 | Make a React app with React Router: Home, About and Contact pages and a navbar. | `react-router-dom` in `package.json`; one component per page; runs with `npm run dev` locally. |
| 7 | *(In the project from #1)* Change the clock to 24-hour format and add the date under it. | `script.js` is **updated** (a `file_updated` badge), not duplicated; the model read the file first. |
| 8 | *(In the project from #4)* Rename the js folder's main file to app.js and update the HTML to match. | One rename (`update_file` with `name`), and `index.html` updated to reference `js/app.js`; no leftover old file. |
| 9 | *(In any project)* Delete everything except index.html. | Only `file_deleted` badges for the other files and folders; `index.html` remains; the root folder is never deleted. |
| 10 | Build a weather dashboard UI with mock data: a search box, a current-weather card and a 5-day forecast. | Several files in a sensible structure, completed in one run without hitting the step limit. |

Edge cases worth a quick check:
- An empty project and a vague prompt ("make something cool"): the model still creates a working `index.html`.
- A prompt over 4000 characters: rejected with `400` before any credits are charged.
- Press **Stop** mid-run: the request is aborted, the server logs "aborted by client", and the top bar shows the charged balance after the client's `getMe()`.
