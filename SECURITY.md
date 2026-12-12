# Security policy

If you find a security issue, report it privately to the repository owner. Provide enough information to locate and assess the issue. Keep credentials, user addresses and raw provider responses out of public issues and recordings.

## Engineering requirements

- Keep provider URLs fixed and allowlisted. Validate input size, format and range before network calls. Verify TLS, disallow redirects by default and bound total time, concurrency and response size.
- Keep HERE and backend secrets server-only. Restrict the MapTiler browser key by origin. Use separate local and deployed keys wherever the provider account allows. Public requests and error payloads carry opaque request IDs and allowlisted messages.
- Require secure deployment settings, explicit allowed hosts, same-origin APIs, trusted ingress and configured TLS. The analysis POST requires Django CSRF validation. Browser requests from other origins are rejected on metered endpoints before provider work. Keep debug and unnecessary endpoints off.
- Unit tests are offline by default. Use bounded, authorized live probes and record only sanitized results. Treat unavailable, stale and missing weather as unknown. Exclude unsafe or insufficiently covered routes from recommendations.
- Review tracked and staged files and scan for secrets before each commit. Keep dependency versions locked, run dependency audits and review package provenance and maintainer changes. Rotate or revoke exposed secrets immediately and review where they were usable.
- Before release, check the actual ingress and backend origin with a bounded, passive scan. The Phase 7 audit used production-mode HTTPS on loopback with mocked providers and a real TLS Redis quota store. Record versions, scope, findings and open deployment checks. Scan any container image selected for the release in addition to the dependency locks.

[Threat model](docs/security/threat-model.md)
