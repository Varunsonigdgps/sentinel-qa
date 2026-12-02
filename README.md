# Sentinel QA

**Self-healing Selenium test automation with flaky-test analytics.**

[![Docker Hub](https://img.shields.io/badge/Docker%20Hub-2023ucs1705%2Fsentinel--qa-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/2023ucs1705/sentinel-qa)
![Python](https://img.shields.io/badge/Python-Selenium-3776AB?logo=python&logoColor=white)
![.NET](https://img.shields.io/badge/.NET%208-ASP.NET%20Core-512BD4?logo=dotnet&logoColor=white)
![SQL Server](https://img.shields.io/badge/Microsoft-SQL%20Server-CC2927?logo=microsoftsqlserver&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-vanilla-F7DF1E?logo=javascript&logoColor=black)

UI tests break for two boring reasons that waste hours of debugging:

1. **A front-end refactor renames an id or class**, so a locator stops matching even though the feature still works.
2. **A test is flaky**: it passes or fails depending on timing or an unreliable backend, so nobody trusts the results.

Sentinel QA attacks both. Its Python + Selenium runner **repairs broken locators automatically** by comparing elements against a stored fingerprint, and the platform **measures how flaky every test is** in Microsoft SQL Server. Every failure comes with a screenshot, the browser console errors and a probable root cause. An interactive website lets anyone try it in a minute.

## Quick start (Docker, one command)

You only need [Docker Desktop](https://www.docker.com/products/docker-desktop/). Download [`docker-compose.yml`](docker-compose.yml) (or clone this repo) and run in the same folder:

```powershell
docker compose up -d
```

Open **http://localhost:8080** and press **Start the 3-step demo**. The first start takes about a minute while SQL Server initialises.
Stop it with `docker compose down` (add `-v` to delete the data too).

## What you can do on the website

| Page | What it does |
|---|---|
| **Guided demo** | Three buttons walk you through it: teach the tests on the original UI, break the UI, see what healed. |
| **Run tests** | Pick the UI version, how strict self-healing is (threshold slider) and attempts per test, then watch a **live view of the browser** Selenium drives. Elements light up green when found and blue when self-healed while a checklist fills in test by test. |
| **UI Lab** | Rename any of the 8 elements the tests use (id, name, button text) or press **Random refactor**. The preview updates as you type, input is validated, and after a run each element shows whether it was healed or lost. |
| **Results** | Pass/heal/fail per run, flaky-test leaderboard, healing log, and per-test details with probable cause, console errors and the screenshot taken at failure. |
| **How it works** | Architecture, the healing algorithm, and an interactive **match calculator** that uses exactly the same formula as the Python engine. |

```
 ┌───────────────────────┐   HTTP/JSON   ┌──────────────────────────┐   ADO.NET   ┌──────────────────────┐
 │ Python runner         │ ────────────▶ │ ASP.NET Core API (C#)    │ ──────────▶ │ Microsoft SQL Server │
 │ Selenium WebDriver    │               │ .NET 8 minimal API       │             │ tables, views (LAG), │
 │ self-healing engine   │ ◀──────────── │ starts runs, live view   │             │ stored procedures    │
 └──────────┬────────────┘  fingerprints └────────────┬─────────────┘             └──────────────────────┘
            │ drives Chrome                           │ serves
            ▼                                         ▼
 ┌───────────────────────┐               ┌──────────────────────────┐
 │ ShopLite demo app (JS)│               │ Website (JavaScript)     │
 │ app under test        │               │ demo, lab, results, how  │
 └───────────────────────┘               └──────────────────────────┘
```

## Features

- **Self-healing locators.** Whenever a locator works, the runner saves a fingerprint of the element (tag, type, visible text, placeholder, aria-label, id, name, classes, nearest ancestor id). When the locator breaks, it scores every candidate on the page with a weighted similarity function. If the best match reaches the threshold (60% by default), the test continues and the healing is logged with the old locator, new locator and confidence.
- **Flaky-test detection.** Tests get up to 3 attempts per run. Across runs, the T-SQL view `vw_TestFlakiness` uses the `LAG()` window function to count how often a test flips between pass and fail.
- **Debugging help on every failure:** a screenshot at the moment of failure, SEVERE browser console messages, the exception, and a root-cause hint (timing, broken locator, app error, assertion, driver problem).
- **Live view:** the runner streams highlighted screenshots (JPEG via the Chrome DevTools Protocol) while it works.
- **A deliberately imperfect app under test (ShopLite):** the v2 variant renames every id/name/class the tests use, recommendations load after a random delay, and the coupon service fails about 30% of the time.

## Tech stack

| Layer | Technology |
|---|---|
| Test automation | Python 3, Selenium WebDriver 4, Chrome / Chromium |
| API | C#, .NET 8, ASP.NET Core minimal API, Microsoft.Data.SqlClient |
| Database | Microsoft SQL Server: tables, constraints, indexes, views with window functions, stored procedures, `MERGE`, JSON check constraints |
| Front end | JavaScript (no framework), SVG charts, HTML, CSS, responsive layout |
| DevOps | Docker multi-stage image, Docker Compose with a SQL Server container and health checks |
| Tests | Python `unittest` for the healing scorer and the failure classifier |

## Run it without Docker

Prerequisites: .NET 8 SDK, Python 3.10+, Google Chrome, SQL Server (Express is enough).

```powershell
py -m pip install -r runner\requirements.txt
cd api
dotnet run
```

Open http://localhost:5080. The database is created automatically from `database/schema.sql` on startup. If your SQL Server instance is not `.\SQLEXPRESS`, change `ConnectionStrings:SentinelQA` in `api/appsettings.json`.

You can also run the tests from the command line:

```powershell
cd runner
py -m sentinel --variant v1 --headless                      # learn fingerprints on the original UI
py -m sentinel --variant v2 --headless                      # refactored UI: watch locators self-heal
py -m sentinel --variant custom --threshold 0.7 --headless  # your UI Lab design, stricter healing
py -m unittest discover -s tests -v                         # unit tests
```

To build the Docker image yourself: `docker compose up -d --build`.

## Project layout

```
database/schema.sql            SQL Server schema, views and stored procedures (idempotent)
api/Program.cs                 REST endpoints (runs, results, healing, fingerprints, lab, live view, trigger)
api/Data/Db.cs                 parameterised ADO.NET helper
api/Data/DbInitializer.cs      creates/upgrades the database on startup, retrying while SQL Server boots
api/Services/RunnerService.cs  starts the Python runner, streams its output and live frames
api/wwwroot/                   the website (index.html, dashboard.js, dashboard.css)
api/wwwroot/demo/              ShopLite, the app under test (elements.js is shared with the UI Lab)
runner/sentinel/healing.py     fingerprinting and similarity scoring (the self-healing engine)
runner/sentinel/runner.py      retries, live view, screenshots, console capture, reporting
runner/sentinel/diagnostics.py root-cause classifier
runner/sentinel/shop_suite.py  the Selenium tests (page-object locators)
runner/tests/                  unit tests
Dockerfile                     one image: .NET runtime + Python + Chromium, runs as a non-root user
docker-compose.yml             the app plus a SQL Server 2022 container
```

## API

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/runs` | start a run |
| POST | `/api/runs/{id}/results` | record a test result (+ optional base64 screenshot) |
| POST | `/api/runs/{id}/healing` | record a healed locator |
| POST | `/api/runs/{id}/finish` | close the run (`usp_FinishRun`) |
| GET/PUT | `/api/fingerprints[/{key}]` | the self-healing memory (`usp_UpsertFingerprint`) |
| GET | `/api/runs`, `/api/runs/{id}` | history and detail |
| GET | `/api/flaky`, `/api/healing`, `/api/stats` | analytics |
| POST/GET | `/api/trigger` | start a run (variant, threshold, attempts), read live progress |
| GET/POST | `/api/live/frame` | latest highlighted screenshot for the live view |
| GET/PUT | `/api/lab` | the UI Lab design (validated server-side) |
| DELETE | `/api/data` | delete all test data |

## Design notes

- **Why a fingerprint plus similarity, not a list of fallback locators?** Fallback lists must be maintained by hand and break the same way. A fingerprint is learned automatically on every passing run.
- **Avoiding wrong heals:** only attributes the original element had are scored, tag and type must match to collect their points, and below the threshold the test fails loudly instead of clicking the wrong element. Unit tests check, for example, that the email field is never confused with the password field.
- **Healed locators persist** in SQL Server, so later runs use the repaired locator straight away. The locator in the test code is still tried, so switching back to the original UI also works.
- **One source of truth for scoring:** the website's match calculator is a JavaScript port of `healing.py`, checked to give identical scores.
- **Security:** all SQL goes through `SqlParameter`; the website escapes every server value before inserting HTML; UI Lab input is validated on both client and server; screenshot file names are generated, never user-supplied; the container runs as a non-root user.
