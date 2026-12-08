---
name: pixel-agents-tutorial
description: Use when someone new to this repository asks how to install, build, run or start using Pixel Agents, asks for a tutorial, a walkthrough or onboarding, or has just cloned the repository and does not know what to do next.
---

# Pixel Agents tutorial

Walk a newcomer from a fresh clone to a working office. This repository is distributed as source: there is nothing to install from npm or a marketplace, the user builds it here.

## How to run the tutorial

- One step at a time. Do the step (or have the user do it), say what they should now see, and wait for them to confirm before the next one. Never paste the whole list.
- Run the shell steps yourself from the repository root; the user does everything that happens in the browser.
- Answer in the user's language. Use `CONTEXT.md`'s terms (Agent, Directory, Area, Map, Portal, Player).
- When a step fails, stop the tutorial there and fix it with the user (`README.md` → Troubleshooting) before going on.
- Ask at the start how much they want: **quick start** (steps 1-5) or **full tour** (all of them).

## Steps

1. **Check the tools.** `node -v` must be 20.19+, 22.13+ or 24+ (the build tools require it; `.nvmrc` names the version the project is developed on). `claude --version` must work: the office runs Claude Code.
2. **Install and build.** `npm install`, then `npm run build`. The build ends with Vite's `✓ built` line and leaves `dist/cli.js`. Warnings about install scripts and chunk size are expected.
3. **Start the server.** Have the user run it in a terminal of their own, because it keeps running and prints a secret:

   ```bash
   node dist/cli.js --port 3100
   ```

   It prints `Pixel Agents server running at http://127.0.0.1:3100/?token=…`. Whoever holds that URL can launch agents and open terminals on this machine: the user opens it themselves and never pastes it into a chat, an issue or a screenshot. Do not read the token back to them.

4. **First look.** The user opens the URL. A greeter walks them through the Intro; one of its steps asks to install the Claude Code hooks into `~/.claude/settings.json` (they make activity show up instantly; declining falls back to reading transcripts). They land in the bundled office: the main office, plus a second map, **Street**.
5. **Launch an agent.** **+** (bottom left) opens the drawer of Directories. **+ Directory** adds a folder (name and path); clicking a Directory launches Claude Code there in the embedded terminal, and a character walks to a Seat. Sessions started in any other terminal appear too once **Settings → Watch All Sessions** is on.
6. **Walk around.** WASD or the arrow keys move the Player. Stepping onto one of the two portal tiles at the bottom edge of the main office's lower middle room carries the Player to Street, and Street's portals bring it back. The map button (under the camera button, left) jumps between maps without walking.
7. **Read the office.** A typing character is writing or running something, a reading one is searching; an amber "..." bubble means the agent wants permission, a green check that its turn ended. The bar on each agent is the context it has left.
8. **Make it theirs.** The arrow beside **+** opens the roster: pick a character to launch as it, or the pencil to edit it in the Characters view. A Directory's settings take default characters, the Areas its agents prefer to sit in, and a **Waiting area**: the one Area its agents walk to when their turn ends and wander in until the next one, so finished agents gather where the user can see them (the Area is painted first, in **Layout → Areas**). **Layout** opens the editor (floors, walls, furniture, Areas, maps, portals).
9. **Design with Claude.** Offer the `office-design` skill: "add a meeting room", "make a second floor and link it", "give this project its own Area". It edits the same files the Layout editor saves.
10. **Keep it current.** Stop the server (Ctrl+C), `git pull`, `npm install`, `npm run build`, start it again. The office, characters and settings live in `~/.pixel-agents/` and survive the update; `--port` keeps a bookmarked URL working.

## Where to send them next

| They ask about                       | Point to                                     |
| ------------------------------------ | -------------------------------------------- |
| Using it from a phone                | `README.md` → "On your phone, via Tailscale" |
| A step-by-step usage guide in Korean | `docs/usage.ko.md`                           |
| Custom furniture art                 | `docs/external-assets.md`                    |
| How it works, contributing           | `CLAUDE.md`, `CONTRIBUTING.md`               |
| An agent that does not show up       | `README.md` → Troubleshooting                |
