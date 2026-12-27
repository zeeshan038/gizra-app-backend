# Flutter: WhatsApp opt-in and phone verification

A cart reminder is sent only when the customer has **both**:

1. opted in to WhatsApp marketing, and
2. verified their profile phone with the OTP below.

The backend stores both and tells the app what to ask. The app must show the UI.
All endpoints except `register` need the customer's Bearer token.

## What to ask

`GET /api/consumer/whoami` (also `/info` and `/profile`) and the `update-profile` response return:

```json
"contact_prompts": {
  "show_whatsapp_opt_in": true,
  "needs_valid_phone": false,
  "needs_phone_verification": true
}
```

Fetch it after login (including Google/Apple) and when checkout opens. After `verify-otp`, fetch it again.

| Flag | Show |
|------|------|
| `show_whatsapp_opt_in` | The opt-in checkbox. Becomes `false` after the customer accepts or says no. |
| `needs_valid_phone` | A phone field. |
| `needs_phone_verification` | The OTP screen for the saved phone. |

Do not use `is_phone_verified` for this. It keeps its old meaning (`1` when a phone is saved) so released apps keep working.

Verification is optional: it must never block signup, checkout or payment.

## Checkbox

Suggested text (have the business approve it before release):

- EN: `Send me cart reminders and offers from Gizra on WhatsApp. Reply STOP at any time to unsubscribe.`
- HE: `שלחו לי תזכורות על הסל ומבצעים מ-Gizra ב-WhatsApp. אפשר להסיר בכל עת בתשובה "הסרה".`

Unticked by default, separate from the terms and conditions checkbox, and optional.

## Consent API

### Signup

`POST /api/consumer/register` accepts an optional `"whatsapp_marketing_opt_in": true`.
Deploy the backend first: older versions reject unknown signup fields with a 403.
For Google/Apple signup, call `update-profile` after login with source `signup`.

### Checkout, profile and popup

`PUT /api/consumer/update-profile`

```json
{ "whatsapp_marketing_opt_in": true, "whatsapp_opt_in_source": "checkout" }
```

| User action | Send |
|-------------|------|
| Ticks the box at signup or checkout | `true` + `signup` / `checkout`, as soon as it is ticked |
| Accepts the popup | `true` + `prompt` |
| Taps an explicit "No thanks" on the popup | `false` + `prompt` |
| Dismisses the popup (close, back, swipe), or leaves a box unticked | **Nothing** |
| Turns the profile toggle on or off | `true` / `false` + `profile` |

- Only `profile` can withdraw existing consent. `false` with `signup` or `checkout` is ignored; `false` with `prompt` never withdraws consent.
- After a dismissal `show_whatsapp_opt_in` stays `true`. Limit how often the app shows the popup.
- Always send a source. Without one, `true` is ignored after a STOP.
- After a STOP, the customer may also need to send `START` on WhatsApp, because Twilio can block the number itself.
- Customers can opt out by replying `STOP` or `הסרה`, and opt back in with `START` or `הצטרף`.

## Phone API

### Save

`PUT /api/consumer/update-profile` with `{ "phone": "0541234567" }`.

- A **changed** number becomes unverified. Saving the same number keeps it verified.
- `400` `"code": "invalid_phone"`: a changed number is not valid. Israeli numbers must be mobile (`0541234567`, `541234567`, `+972541234567`).
- `403` `"msg": "Phone is already taken"`: another account uses it.

### Send the code

`POST /api/consumer/phone/send-otp`, empty body. The code goes to the saved profile phone by WhatsApp and/or SMS. It is never in the response.

| Response | Meaning |
|----------|---------|
| `200` | Sent |
| `400` `invalid_phone` | Save a valid phone first |
| `429` `otp_cooldown` | Wait `resend_after_seconds` (60 s between codes) |
| `503` `otp_not_sent` | No channel delivered; offer retry |

### Verify

`POST /api/consumer/phone/verify-otp` with `{ "otp": "123456" }`.

| Response | Meaning |
|----------|---------|
| `200` | Verified |
| `400` `invalid_otp` | Wrong code (5 attempts per code) |
| `400` `otp_expired` | Expired (5 minutes), or the phone changed since it was sent |
| `429` `otp_attempts_exceeded` | Request a new code |

Error bodies are `{ "status": false, "code": "...", "msg": "..." }`.
