# DSP Operator delivery plan

The [product requirements](README.md) lead to three deliverables.

| Stages | Deliverable | Dependency |
| --- | --- | --- |
| 1–3 | First release of the manual editor | Static hosting and reference files. No hardware required. |
| 4–5 | Control and manual tuning over WebHID | A stock FusionAmp 1.x on ADAU1450 for hardware verification. |
| 6 | Automatic correction from imported measurements | A verified manual tuning cycle on hardware. |

Define the custom firmware interface during stage 1. Additional hardware
profiles can proceed in parallel once the shared WebHID path is in place.

## 1. Build the project editor

Start with a stereo pair of FusionAmp 1.x modules. Use the documented
1.51 processing path as the first offline example. Model two or three outputs,
three presets, a common nine-section EQ and 15 biquads per output at
93,750 Hz. Keep firmware-specific limits in the profile.

Implement the static application, project files, channel assignments, preset
management, selective links and undo. Display the selected preset, signal
path and available filter sections together.

**Acceptance check**

Create the pair in a browser with no WebHID support. Link the woofer
delays, adjust only the right speaker's trim, duplicate a preset and undo
a linked edit. Save and reopen on another computer. The links, independent
trims and preset contents survive.

## 2. Design filters and inspect the response

Implement gain, polarity, delay, peaking and shelving EQ, high-pass and
low-pass sections, cascaded crossovers and bypass. Plot magnitude and phase
for the selected section and complete path. Compare the requested response
with the one computed from the coefficients the device will receive.

**Acceptance checks**

- Link the [fourth-order Linkwitz–Riley crossovers](https://www.linkwitzlab.com/filters.htm#3)
  of both speakers. With ideal, aligned drivers, both branches are about
  −6.02 dB at the crossover and sum to 0 dB. Reversing one polarity produces
  a null there.
- In the 1.51 example a 1 ms request becomes 94 samples. Reject a sixteenth
  channel section and an unstable quantised biquad. The stock profile offers
  no FIR upload.
- Compare encoded values against independent vectors from
  `hyretro/scripts/fusion_eq.py` and `hyretro/scripts/fusion_channel.py`.

## 3. Exchange files and predict the acoustic response

Implement [file exchange](README.md#file-exchange-in-the-first-release)
and assign imported data to the appropriate speaker and driver. Overlay the
measured and predicted responses. Compare individual drivers with their
complex sum when phase and timing permit. Support FIR inspection without
requiring an FIR-capable board.

**Acceptance checks**

- Import REW measurements and filters, a WAV impulse and asymmetric FIR
  taps. Reopen the project without the source files. Check the curves, tap
  order, sample rate, relative timing and bypass states.
- Reimport exported files and compare values within the format's precision.
  Flag missing phase and unsupported filter types. Reject malformed files
  without altering the current project.
- Serve the built files from a static host. Complete stages 1–3 without
  a connected module, USB permission or a backend.

## 4. Connect the first stock FusionAmp and read its state

Record the board revision, controller identity, DSP program, HID descriptor
and a small set of reference exchanges. Controller build 50 can mean either
1.50 or 1.51. When the exact release is unknown, enable only operations
verified across all matching variants.

Separate WebHID session handling from the protocol code that encodes commands,
decodes replies and plans writes. The editor works with parameters, units and
limits supplied by the profile. Adding a device with an existing control
should require no new USB logic in that control.

Use `hyretro/web`, `hyretro/evidence/usb/2026-09-23-stock-read` and
`hyretro/tests/webhid.test.mjs` as references. Exercise identity, status and
configuration reads before any controls. Run the hardware check on stock
firmware. The HYUS diagnostic bridge does not run the stock audio program.

**Acceptance check**

Match a known capture, then read the physical module from the browser
without changing settings. Use descriptor fixtures for PSC2 and
FusionAmp with identical USB IDs. A bootloader, malformed report, unsupported
firmware or cancelled chooser cannot lead to a settings write.

## 5. Control, apply and verify on hardware

Start with mute, volume, input, preset and meters. Add configuration changes,
then common EQ and channel banks for one selected preset. Compare project and
device, back up readable data, preview changes, write, read back and request
activation. Repeat with two modules, including independent operation when
only one is connected.

**Acceptance checks**

- A one-field edit preserves unrelated remote changes. A late response,
  unsolicited meter report or disconnect never causes a second write.
- On the physical module, record a baseline, apply a known PEQ and delay,
  compare the measured change against the quantised prediction and restore
  the original settings. Verify persistence after a power cycle where claimed.
  **This manual check must pass before starting automatic correction.**
- Verify a linked change separately on both devices. Simulate loss of the
  second connection and demonstrate recovery without rewriting the first.

## 6. Fit a target curve

Use the manual editor's quantised model to evaluate every proposal. Display
the change in RMS magnitude error in dB over a fixed logarithmic frequency
grid. Allow cancellation without losing edits.

| Order | Work | Acceptance check |
| --- | --- | --- |
| 6a. PEQ | Fit an imported response within the available EQ sections, frequency, Q and gain limits. | Leave an on-target response unchanged. Reduce the error of a broad peak. Report a deep dip that cannot be corrected within the boost limit. |
| 6b. FIR | Fit taps within the profile's rate, length, headroom and latency limits. | Compare the response of the exported taps with the prediction. Reject an incompatible rate or an overlong filter. |
| 6c. Combined | Allocate correction between PEQ and FIR. Evaluate the complete cascade against the same target. | Show the residual and cost of each alternative. Preserve locked sections and links. Accept and undo the whole proposal in one step. |

## Parallel work on custom firmware

Start alongside the first profile. Agree on a stable program identifier,
protocol version, channel map, processing rates, coefficient formats, limits,
and which parameters are shared. Specify how to read current values, stage
and activate a change, persist it and report a failure.

Check the layout against Sigweft's `.map.tsv` where available. Keep address
mappings in the profile. Projects refer to named parameters such as the
common input FIR and never supply arbitrary device addresses.

**Acceptance check**

A reference program exposes the FIR before the split and a PEQ on each
output. Changing one output leaves its neighbours untouched.
A different program layout or processing rate invalidates stale transfers.

## Hardware checks by profile

| Target | Demonstration required before enabling the operation |
| --- | --- |
| PSC2 / DSP2W 1.5 | Verify the processing rate and channel order. Confirm that both halves of a flash row and the final preset activation are handled correctly. Interrupt a simulated upload between halves and show that the next session cannot resume on an unknown cursor. |
| FusionAmp 1.x | Compare a fresh status read and a one-field control edit against the reference codec. On a compatible build, verify common EQ integrity, channel coefficients and delay, then check data in storage separately from the reload request. |
| FusionAmp 5.x | Identify the active FIR mode and capacity. Verify coefficient order, lengths and bank boundaries with an asymmetric impulse. Keep ambiguous OEM layouts unavailable until the transfer and processing lengths are reconciled. |
| miniDSP 8x8 Kit | Capture the actual HID interface, identify the installed plug-in and validate a known routing matrix, input and output EQ, gain and delay. A project for a different plug-in must fail the compatibility check. |
| Modified modules | Check firmware and DSP identities together. Verify the advertised sample rates, parameter limits, updates and persistence against the corresponding build. |

For each supported operation, distinguish a simulation, a replay of a real
capture and a successful hardware check. Record the model, firmware and
measured result. Apply the same progression to future modules.
