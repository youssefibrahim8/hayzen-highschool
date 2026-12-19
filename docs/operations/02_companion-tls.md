# Configure verified HTTPS for iPad pairing (advanced)

The desktop and its admin endpoints remain loopback-only. iPad pairing is off until you enable it in **Settings → iPad & Tablets**. Unconfigured setups can still explicitly use the legacy HTTP listener, which is not encrypted by Hayzen. Never use the legacy listener on public Wi-Fi.

If you manage a private network or encrypted overlay and already have a certificate and DNS name your tablet can verify, Hayzen can serve **HTTPS and secure WebSockets** directly. This protects traffic between your tablet and the desktop; it does not add a separate application encryption protocol or replace Hayzen's QR and paired-device checks.

## Before turning it on

1. Choose an IPv4 address assigned to this desktop on a private network (10/8, 172.16/12, 192.168/16) or an overlay using 100.64/10. Make the certificate's DNS name resolve to that specific interface from the tablet. Use a stable private address. Keep the port private; don't forward it to the internet.
2. Obtain a valid TLS server certificate with that **exact DNS name** in its Subject Alternative Names, its matching unencrypted PEM key, and any required intermediate certificates. The cert file should contain the leaf first, then intermediates. Store the files outside the repository with access limited to the account running Hayzen. Don't upload or share the key.
3. The tablet must already trust the issuing CA. Use a certificate that the tablet trusts normally or your organization's approved CA distribution. [Apple's certificate trust guidance](https://support.apple.com/en-us/102390) explains the trust distinction. Hayzen never installs roots or asks you to bypass a browser warning. If Safari warns about trust or a name mismatch, stop and correct the certificate or DNS.

Set these four environment variables for the **desktop app process**, then launch or restart it:

| Variable                    | Value                                                              |
| --------------------------- | ------------------------------------------------------------------ |
| `HAYZEN_COMPANION_TLS_HOST` | Exact DNS name from the certificate, with no scheme, port, or path |
| `HAYZEN_COMPANION_TLS_BIND` | The desktop's selected private/overlay IPv4 address                |
| `HAYZEN_COMPANION_TLS_CERT` | Absolute path to the PEM certificate chain                         |
| `HAYZEN_COMPANION_TLS_KEY`  | Absolute path to the matching PEM private key                      |

On the first use, turn on **Allow iPad over local Wi-Fi**. Settings should say **HTTPS**. Scan the newly generated QR code; it advertises just the verified name on port 47821. Keep the existing scoped desktop approval and device revocation rules. You might need to pair again or reinstall the Home Screen shortcut when moving from the legacy HTTP address to HTTPS, because Safari treats them as different origins. Review and revoke the old pairing once the HTTPS pairing works.

## Failure and compatibility

With any TLS setting present, pairing does not fall back to HTTP. If files are missing, the name or key does not match, the certificate dates are invalid, or the private address/port is unavailable, the companion listener remains off and desktop Settings reports the failure. The desktop remains available. A saved HTTPS-only preference also blocks fallback after a restart without the variables. To intentionally stop using HTTPS, turn off Wi-Fi pairing (or use **Forget saved HTTPS preference** when it is already off), remove all four variables, and restart. Re-enabling the unconfigured legacy listener is an explicit choice to use unencrypted HTTP, not a recovery step for a failed HTTPS setup.

This does not provide certificate issuance/renewal, automatic iPad trust, native client certificate authentication, or a guarantee that a particular iPadOS/Home Screen build works. Test the connection on your own tablet before relying on it. Restart Hayzen after replacing the certificate files.
