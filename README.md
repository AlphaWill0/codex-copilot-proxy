# Codex Copilot Proxy

Use your GitHub Copilot account for new Codex conversations on macOS. The proxy runs on your Mac, listens on `127.0.0.1:49281`, and sends model requests through the GitHub Copilot SDK. If Copilot rejects a request, Codex shows an error. There is no automatic fallback to OpenAI billing.

## Quick start

You'll need a logged-in macOS desktop session, Codex, and a GitHub token with Copilot access to at least one model supported by Codex. The installer recognizes the Codex CLI and the copies bundled with Codex and ChatGPT for macOS. Setup needs internet access to download its pinned Node.js runtime and npm dependencies. Apple Silicon has been tested. Intel Macs have an installer build path but have not been tested.

1. [Download the source ZIP](https://github.com/AlphaWill0/codex-copilot-proxy/archive/refs/heads/main.zip), unzip it, and open Terminal in the extracted folder. If you use Git, run `git clone https://github.com/AlphaWill0/codex-copilot-proxy.git` and then `cd codex-copilot-proxy`.
2. Run the installer. It checks the Node.js download against a pinned SHA-256 digest and installs the locked dependencies. You don't need administrator privileges or a preinstalled copy of Node.js.

   ```sh
   bash install.sh
   ```

3. At the `GitHub Copilot token:` prompt, paste your token and press Return. Terminal hides your input. The installer verifies the connection, saves the token in your login Keychain, and sets the proxy as the default provider for new conversations.
4. When you see `Installed for new Codex conversations`, **start a new conversation**. Existing conversations can keep the provider they started with. The proxy starts automatically when you log in.

## Verify routing

From the source folder, run:

```sh
bash install.sh --verify
```

Verification sends a real model request and uses Copilot quota. It checks that the model echoed a fresh random value, then matches the response ID, model, and input/output token counts against the SDK usage record. A successful check prints `"provider": "copilot"` and the token counts. To test another supported model, append its model ID to the command.

## Change tokens or upgrade

| Task | Command |
| --- | --- |
| Replace an expired token | Run `bash install.sh --set-token` and enter the new token at the hidden prompt. |
| Upgrade the proxy | Download the new source and run `bash install.sh` from that folder. The installer reads the existing token from Keychain. |
| Set up another Mac | Follow the quick start on that Mac with your own token. Setup generates a separate local proxy key for each installation on a new Mac. |

During an upgrade, the installer verifies the candidate on a separate port, waits for the old service to unload, and retries temporary registration conflicts. If activation fails, it attempts to restore the previous service and checks that it responds. A request in progress during the switch may need to be retried.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| The installer cannot find Codex | Set `CODEX_COPILOT_CODEX_BIN` to the full path of the Codex executable, then run the installer again. |
| A conversation still uses its previous provider | Start a new conversation after the installer reports success. |
| Codex keeps reconnecting | Check the local service using the commands below. If it responds, use `bash install.sh --verify` to check the upstream connection. |
| Verification fails | Check that your token is valid and that your Copilot account can access the selected model. Use `bash install.sh --set-token` to replace the token. |

Run these commands in Terminal even if Codex cannot connect:

```sh
launchctl print "gui/$(id -u)/com.local.codex-copilot"
curl --noproxy '*' -fsS http://127.0.0.1:49281/health
```

The health endpoint reports whether the local service is listening. If the service is missing or will not start, rerun `bash install.sh` from a known working copy. Before switching versions, the installer backs up any existing launch service and Codex configuration to the new release's `recovery/` folder. Compare those backups with your current settings before restoring files by hand.

## Files and local data

| Location | Contents |
| --- | --- |
| [src/](src/) | HTTP server, Codex input conversion, Copilot requests, response streaming, and Keychain access. |
| [scripts/](scripts/) | Installation, login service management, Codex configuration, and routing verification. |
| [test/](test/) | macOS service upgrade and rollback tests using temporary service names and ports. |
| `~/.local/share/codex-copilot/` | Installed runtimes and releases, model catalog, local proxy key, and recovery copies. |
| `~/Library/Logs/codex-copilot/` | `requests.jsonl` contains response IDs and SDK usage. `service.log` contains service diagnostics. |
