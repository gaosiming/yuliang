# Security Policy

## Local-First Security Architecture

YuLiang (余粮) is designed from the ground up as a **local-first** desktop utility:

- **Zero cloud backend**: No API keys, account tokens, usage logs, or notifications are ever sent to any YuLiang server.
- **OS Keychain storage**: Credentials are stored in macOS Keychain, Windows Credential Manager, or Linux Secret Service (with a `0600` local fallback only when no system keyring daemon exists).
- **Loopback-only bridge (`127.0.0.1`)**: The optional local HTTP/SSE bridge binds exclusively to `127.0.0.1`, enforces strict localhost CORS, and uses `0600` local trust handshakes (`~/.yuliang/bridge-trust.json`) or scoped bearer tokens.
- **Safe action allowlisting**: Interactive pet broadcasts only permit explicitly allowlisted app activations and safe URL schemes (`http`/`https` or registered app deep-links), rejecting shell execution or arbitrary command schemes.
- **Archive safety**: Live2D / custom pet pack `.zip` imports validate every archive entry against Zip-Slip path traversal.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue.

1. Use GitHub's **Security Advisories** (*Security → Advisories → Report a vulnerability*) on `gaosiming/yuliang`.
2. Include reproduction steps, affected platform/version, and potential impact.
3. We will acknowledge reports within 72 hours and coordinate a fix before public disclosure.
