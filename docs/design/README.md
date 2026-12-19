# Interface design record

The design review and build plan behind the 2026-12 interface redesign, and the static prototype it
was tested against.

- `REVIEW.md`: the diagnosis, the design tokens and the motion rules.
- `REVIEW-2.md`: the build plan, one section per change (A to H), with tests and done-when lines.
- `prototype/`: open `prototype/index.html` in a browser. No server or install.
- `contrast.mjs`: `node docs/design/contrast.mjs` prints the WCAG contrast of every token pair in
  both themes. The values in `client/src/styles/tokens.css` are the source of truth; keep the two in step.
- `REVIEW-3.md` and `BUILD-PLAN-3.md`: the usefulness round (December 18, 2026): what the tool does
  for people and where it falls short, and the phased build plan that follows from it.
