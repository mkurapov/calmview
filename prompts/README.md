# Prompts for other agents

Copy-paste prompts for running `/calmview:map` without Claude Code, for example with GitHub Copilot in VS Code. They point the agent at this repo's command, skills and scripts, so nothing gets installed in the repo being mapped.

These haven't been tested as much as the Claude Code plugin. Check the result against the checker's warnings, and against a Claude Code run if you can.

## Setup

1. Clone calmview into your home folder and check that Node is installed (22 or newer is best):

   ```bash
   git clone <calmview repo url> ~/calmview
   node --version
   ```

   On Windows, in PowerShell, clone to `$HOME\calmview` instead.

2. Open the repo you want to map in VS Code and switch Copilot Chat to **Agent** mode. Ask and Edit modes can't run the checker or the renderer.

3. Paste the prompt that matches where VS Code runs. Check the bottom-left corner:

   | VS Code shows | Prompt | Notes |
   | --- | --- | --- |
   | Nothing (macOS or Linux) | [map-macos-linux-wsl.txt](map-macos-linux-wsl.txt) | Use as is. |
   | `WSL: <distro>` | [map-macos-linux-wsl.txt](map-macos-linux-wsl.txt) | Clone calmview and install Node **inside WSL**. Keep the repo in the Linux file system, not `/mnt/c`. |
   | Nothing (Windows) | [map-windows.txt](map-windows.txt) | Replace `C:/Users/NAME` with your home folder (`echo $HOME` in PowerShell). |

   Don't mix the two on Windows: if VS Code isn't connected to WSL, use a PowerShell terminal, not a WSL one. Otherwise file paths and command paths won't line up. To use WSL, run **WSL: Reopen Folder in WSL** first.

## Options

- **Map part of a monorepo:** add a sentence at the end, for example `Map only services/payments.`
- **Elsewhere than `~/calmview`:** replace the path everywhere it appears in the prompt.

## Output

The model is `<scope>.architecture.json` in the repo, with a standalone `<scope>.html` next to it. Paths inside the model are relative to the repo root and use forward slashes. So a model written on any OS checks and renders the same everywhere, and you can re-render it without an agent:

```bash
node ~/calmview/scripts/render.mjs <model>.architecture.json -o <model>.html
```
