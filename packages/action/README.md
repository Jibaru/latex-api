# LaTeX API GitHub Action

Compile a LaTeX project with the [LaTeX API](https://latex-api.crafter.run) on every push: no TeX installation on the runner, errors annotated on the right line of the diff, a job summary, and optionally a [permanent link](https://latex-api.crafter.run/docs/links) that always shows the latest successful PDF.

```yaml
- uses: actions/checkout@v4
- uses: jibaru/latex-api/packages/action@main
  id: latex
  with:
    token: ${{ secrets.LATEX_API_TOKEN }}   # personal token from the dashboard
    path: thesis
    link: thesis                            # optional → https://latex-api.crafter.run/d/<handle>/thesis
- uses: actions/upload-artifact@v4
  with:
    name: pdf
    path: ${{ steps.latex.outputs.pdf }}
```

Inputs, outputs and more examples: https://latex-api.crafter.run/docs/github-action

## Development

`dist/index.mjs` is committed, because GitHub runs it straight from the checkout. After changing `src/` (or the SDK), rebuild and commit the bundle; CI fails when it is stale.

```bash
pnpm --filter @latex-api/action build
pnpm --filter @latex-api/action test
```
