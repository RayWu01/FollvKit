> **FollvKit 副本**：不包含 TikHub、MediaCrawler 或任何远程抓取命令。视频证据由用户提供本地文件；本文件只保留证据完整性原则。

# Video Evidence Integrity

Use this reference when reviewing a user-supplied video/audio file, OCR/ASR
output, a full-video multimodal model, or an illustrated compliance report.

## Non-Negotiable Boundaries

- **No remote acquisition.** This FollvKit copy does not fetch videos from short
  links, does not call TikHub/MediaCrawler, and does not log in to a platform.
  Ask the user to download the file themselves and provide the path.
- Do not upload the file to any third party until the user has been told which
  file leaves the machine, where it goes, and has explicitly agreed.
- Keep raw frames, audio, transcripts, model outputs, screenshots and reports in
  a local gitignored directory. Do not commit or publish them.
- Never print or report API keys, cookies, authorization headers, account
  security identifiers, cache tokens, or signed media URLs.

## Evidence Workflow (local file)

1. Confirm the file is the intended version: ask for the source URL/caption and
   keep it separate from the caption the user wants reviewed.
2. Validate with `ffprobe`; record duration, dimensions, codecs, byte size and
   SHA-256. Compare several timestamps with the platform page or a second copy
   when possible.
3. Run `tools/analyze_video.py` to prepare frames, audio and technical signals.
   This is evidence preparation, not semantic review of every frame.
4. Only after validation, run OCR/ASR or an authorized multimodal model.
5. Label incomplete media; a stalled download, missing `moov` atom, failed
   `ffprobe` or unexpected duration means the file cannot be used as reviewed
   evidence.

## Source Ledger

Keep these evidence classes separate in notes and reports:

| Evidence class | What it proves | What it does not prove |
| --- | --- | --- |
| User-supplied caption | What the user pasted | Current platform caption or actual media content |
| Platform page screenshot | What the user saw at capture time | That media bytes, caption and current page all match |
| Downloaded media | The exact reviewed bytes identified by hash | Product qualifications, price rules, rights, or current post state |
| Local frames/audio | Visible/audible evidence at recorded timecodes | Unsampled short events or external context |
| OCR/ASR | A machine-generated text hypothesis | Exact wording when confidence or audio quality is poor |
| Multimodal model output | A model observation over the submitted media | Platform truth, legal conclusion, or proof without timecode corroboration |

If the user caption, screenshots, thumbnails and media disagree, report a
`来源一致性异常`. State the exact mismatch and preserve all versions. Possible
causes may include short-link remapping, dynamic creative, stale cache or
platform changes, but keep every cause as a hypothesis. Do not accuse the user,
platform or creator of falsification without independent evidence.

## Frame and Audio Coverage

- `tools/analyze_video.py` performs evidence preparation, not semantic review of
  every frame. Its scene detection and technical filters may decode the full
  stream, while semantic inspection still covers sampled frames.
- Report the exact sample count and strategy: opening, scene changes, periodic,
  sensitive timecodes, and ending.
- Use `关键帧/抽帧审核 + 完整视频多模态分析` when that is the actual method.
- Use `逐帧语义审核` only when every decoded frame was individually subjected
  to the claimed semantic process and the count is recorded.
- Increase sampling for high-risk, regulated, long, or fast-cut videos. Do not
  issue `Pass` when a material visual or audio surface remains unreviewed.
- Treat Whisper/OCR output as untrusted transcription until it matches audible
  speech, visible captions, or a supplied script. Preserve uncertain text as
  `不清楚/待核验`; do not repair it from context and present the repair as fact.

## Full-Video Multimodal Review

Gemini or another video-capable model is optional. Use it only when an available
configured channel is authorized for the task.

1. Tell the user the file will be sent to that provider; get explicit consent.
2. Submit the validated video payload, not only contact sheets, when claiming
   full-video analysis.
3. Prompt for structured JSON with full-timeline segments, exact timecodes,
   visible text, audible text marked by confidence, risk checks, and missing
   evidence.
4. Save the raw response locally and require an explicit success response.
5. Reject fallback objects such as "analysis failed, assume quality is good".
   A failed model call contributes no compliance evidence.
6. Cross-check every material finding against original frames, visible captions,
   audible speech, or another independent source. Model statements without a
   confirmable timecode remain inference.
7. Do not let a model identify a person, product qualification, medical
   condition, price truth, copyright ownership, or AI-generation status solely
   from appearance.

## Illustrated Reports

When the user requests PDF or illustrated output, include:

- scope, platform, risk level, evidence date, and non-legal-advice boundary;
- source ledger and any caption/metadata/media mismatch;
- timeline findings with timecodes and rule labels;
- contact sheets plus enlarged high-risk frames with captions;
- separate sections for confirmed observations, model observations, and items
  awaiting product-page/qualification/authorization evidence;
- acquisition coverage and limitations;
- remediation and a release checklist.

Before delivery, visually inspect every PDF page, verify images are embedded,
check text extraction, and search the output for secrets or signed URLs. Keep
the report local unless the user explicitly authorizes publishing it.
