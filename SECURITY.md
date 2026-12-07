# Security Policy

OfficeClaude is a local app maintained by one person. This policy covers the software in this repository: the Node server, the browser UI, the official Claude Code plugins (`officeclaude`, `officeclaude-permissoes`, `officeclaude-mensagens`), and the installers. It does not promise a formal SLA.

## Supported versions

Only the latest released version is supported (today, the current `0.1.x` release). Older patches and previous minor lines are not maintained separately. Please reproduce the issue on the latest release before reporting.

| Version | Supported |
| ------- | --------- |
| Latest release | Yes |
| Anything older | No — please update |

## Reporting a vulnerability

Please report privately. Do **not** open a public issue, discussion, or pull request that describes the vulnerability, includes a proof of concept, or discusses impact.

Use GitHub private vulnerability reporting:

1. Open this repository on GitHub.
2. Open the **Security and quality** tab (some views still label it **Security**).
3. Choose **Report a vulnerability** and submit the form.

If that button is missing, private reporting may not be enabled yet: open a public issue *only* to ask for a reporting channel, and do not include technical details.

There is no security contact email for this project.

### What to include

- The OfficeClaude version (the release tag, or the `version` field in `package.json`).
- The affected part (server, UI, a plugin, the optional remote port, Docker, and so on).
- What happens, and why it matters (who can do what, and from where).
- Steps to reproduce, including OS, Node version, Docker or not, and any non-default bind or host settings (`OFFICECLAUDE_HOST`, `OFFICECLAUDE_BIND`, remote setup).
- A patch or a test is welcome, but not required.

### Response

This is a one-person project, so timing will vary. I will try to acknowledge a report within 7 days. I cannot promise a fix date or a severity rating on a fixed schedule.

## Scope

OfficeClaude listens on `127.0.0.1` by default. Opening it to the network, or turning on the phone/remote port, is optional and documented in the README section **Privacy and security**. Reports are assessed against that model.

**In scope — please report:**

- Cross-site scripting or other injection in the UI.
- Cross-site request forgery, Origin or Host checks that can be bypassed, DNS rebinding, or any way for another site or another local origin to act on the office.
- Features that should stay local-only remaining available when the port is bound to the network.
- Secrets from agent output, logs, or the UI reaching the browser unmasked, or being stored unsafely.
- Authentication or session issues on the optional remote (phone) port, including login bypass.
- Forged plugin or hook events, or approving permissions / running commands without going through the documented safeguards.
- Path traversal or reading files outside the folders OfficeClaude is supposed to touch.
- The OfficeClaude network port (4849) or discovery (4850) exposing anything beyond the read-only summary described in the README section **Rede do OfficeClaude**, accepting writes, or any way for data received from a peer to inject markup or script into the UI.
- The online network port (TCP 4852, `server/mesh/`): this port is meant to be reachable from the internet (the router opens it through UPnP-IGD or NAT-PMP, or you forward it by hand), and only the encrypted mesh protocol answers on it. Please report anything that gets past the handshake without the network secret (from the `OC1-...` invite code), decrypts or replays traffic, forges or alters another member's signed summary or member card, makes a node relay without the TTL and (id, seq) limits, gets anything other than the validated read-only summary out of a member, makes OfficeClaude talk to anything other than the members' own endpoints and the local router (UPnP/NAT-PMP), or leaks the secret, the invite code or the signing key (`<dataDir>/mesh.json`) into logs, the summary, mesh messages or the UI outside the local port.
- OfficeClaude contacting any third-party server. The online network is peer to peer between the members' machines (and each member's own router); there is no rendezvous, relay or STUN/TURN server.

**Out of scope — usually not a vulnerability:**

- The documented local model: any program or person that can open `http://localhost:4848` on the same machine can also answer permission prompts, send messages, or (if `OFFICECLAUDE_PTY=1`) use the interactive terminal. Reports that only demonstrate this are not vulnerabilities.
- Choosing to expose the port (`OFFICECLAUDE_HOST=0.0.0.0` or `OFFICECLAUDE_BIND=0.0.0.0`) or to run the remote port over plain HTTP (`OFFICECLAUDE_REMOTE_INSECURE_HTTP=1`).
- Operational risks already warned about in the README (a weak remote password, or opening the remote port on a network you do not trust).
- Bugs in Claude Code, Codex, OpenCode, or other third-party tools.
- A peer on your network lying about its own summary: there is no central server to verify it (documented in the README).
- The online network trust model: anyone holding the invite code is a member. A member can see the summaries of the other members (the same read-only summary as on the LAN), lie about its own summary, refuse to relay, or claim a member id it reaches first (the first signing key seen for an id is pinned). Use **New code** in the Online tab to drop people who should no longer be in. With nobody reachable (everyone behind CGNAT, no UPnP, no open port), members cannot connect at all: that is a documented limit, not a bug.
- Exposing port 4852 itself: it is opened on purpose while this machine is in an online network. Set `OFFICECLAUDE_MESH_PORT=0` to turn the online network off, or `OFFICECLAUDE_MESH_UPNP=0` to keep the router from opening it.
- The network trust model itself: the OfficeClaude network trusts the LAN, with no authentication or encryption, so any machine on it can announce itself or spoof UDP packets. Keep ports 4849 (TCP) and 4850 (UDP) restricted to the company network in the firewall. Reports are still welcome when a single forged packet can knock real colleagues off the list, hijack the identity of a colleague who is online, or turn other instances into a traffic source.
- The original Habblaud project and Habblaud World (they are not this repository).
- Feature requests, or theoretical issues with no practical way to exploit them.

## Coordinated disclosure

Please wait until a fix is released, or until we agree on a date, before publishing details. I will aim to credit the fix in a GitHub security advisory and/or the changelog when that is appropriate.

## Credit

If you want to be credited, say so in the report (a GitHub handle or a name is enough). I will include that credit in the advisory and/or the changelog unless you prefer to stay anonymous.
