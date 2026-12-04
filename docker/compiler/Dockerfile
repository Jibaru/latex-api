# syntax=docker/dockerfile:1.7
# latex-compiler: TeX Live 2026 trimmed to what papers, CVs, brochures and posters need.
# Runs one compile per container; see docker/compiler/compile.sh.
FROM debian:trixie-slim AS base

ARG TEXLIVE_MIRROR=https://mirror.ctan.org/systems/texlive/tlnet
ENV DEBIAN_FRONTEND=noninteractive \
    TEXDIR=/opt/texlive \
    PATH=/opt/texlive/bin/x86_64-linux:/opt/texlive/bin/aarch64-linux:$PATH

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl perl xz-utils fontconfig libfontconfig1 tini \
      libc6 libgcc-s1 libstdc++6 \
 && rm -rf /var/lib/apt/lists/*

# ---- TeX Live base (scheme-small: pdftex, xetex, luatex, biblatex, pgf, fontspec)
COPY texlive.profile /tmp/texlive.profile
RUN set -eux; \
    mkdir -p /tmp/install-tl && cd /tmp/install-tl; \
    mirror=$(curl -fsSIL -o /dev/null -w '%{url_effective}' "${TEXLIVE_MIRROR}/install-tl-unx.tar.gz" \
      | sed 's#/install-tl-unx.tar.gz$##'); \
    echo "TeX Live mirror: ${mirror}"; \
    curl -fsSL "${mirror}/install-tl-unx.tar.gz" | tar xz --strip-components=1; \
    ./install-tl --profile=/tmp/texlive.profile --repository "${mirror}" --no-interaction; \
    rm -rf /tmp/install-tl /tmp/texlive.profile

# ---- Extra collections and packages for the target document types.
# tlmgr updates itself first: the base layer may be cached from an older tlmgr than the mirror requires.
# NEVER add collection-publishers or collection-fontsextra: they pull 2+ GB of fonts.
# mirror.ctan.org redirects every request to a different mirror, and a mirror a day behind
# the base install makes tlmgr refuse ("remote database older than local"). Each attempt pins
# one concrete mirror for the whole step and moves on to another if it is down or stale.
RUN set -eux; \
    for attempt in 1 2 3 4 5 6; do \
      mirror=$(curl -fsSIL -o /dev/null -w '%{url_effective}' "${TEXLIVE_MIRROR}/tlpkg/texlive.tlpdb.sha512" \
        | sed 's#/tlpkg/texlive.tlpdb.sha512$##') || mirror="${TEXLIVE_MIRROR}"; \
      echo "attempt ${attempt}: ${mirror}"; \
      if tlmgr option repository "${mirror}" && tlmgr update --self && tlmgr install \
        collection-pictures collection-latexextra collection-bibtexextra collection-luatex \
        collection-fontsrecommended collection-langspanish collection-mathscience collection-binextra \
        latexmk biber ieeetran fontawesome5 fontawesome6 academicons simpleicons \
        roboto sourcesans lato raleway fira firamath inter montserrat \
        lm-math xits libertinus-fonts gnu-freefont \
        biblatex-ieee biblatex-apa \
        newtx newpx txfonts pxfonts fontaxes kastrup boondox mathalpha stix2-type1 stix2-otf ly1; \
      then break; fi; \
      if [ "${attempt}" = 6 ]; then echo "no usable TeX Live mirror" >&2; exit 1; fi; \
      sleep 10; \
    done; \
    tlmgr option repository "${TEXLIVE_MIRROR}"; \
    tlmgr option autobackup 0; \
    rm -rf /opt/texlive/tlpkg/backups /opt/texlive/texmf-dist/doc /opt/texlive/texmf-dist/source

# ---- Fonts: let fontspec find TeX Live OpenType fonts by family name.
RUN set -eux; \
    mkdir -p /etc/fonts/conf.d; \
    ln -sf /opt/texlive/texmf-var/fonts/conf/texlive-fontconfig.conf /etc/fonts/conf.d/09-texlive.conf; \
    fc-cache -fs; \
    luaotfload-tool --update --force || true

# ---- Hardening defaults baked into texmf.cnf (the runtime also disables shell escape).
RUN set -eux; \
    printf '\n%% latex-api hardening\nshell_escape = f\nopenout_any = p\nopenin_any = a\n' >> /opt/texlive/texmf.cnf; \
    mkdir -p /var/cache/biber && chmod 1777 /var/cache/biber; \
    useradd --uid 1000 --user-group --no-create-home --shell /usr/sbin/nologin tex

# ---- Warm up formats and font caches with one document per engine.
COPY warm /tmp/warm
RUN set -eux; cd /tmp/warm; \
    latexmk -pdf -interaction=nonstopmode -halt-on-error warm-pdflatex.tex; \
    latexmk -xelatex -interaction=nonstopmode -halt-on-error warm-xelatex.tex; \
    TEXMFVAR=/opt/texlive/texmf-var latexmk -lualatex -interaction=nonstopmode -halt-on-error warm-lualatex.tex; \
    cd / && rm -rf /tmp/warm; \
    ls /opt/texlive/texmf-var/luatex-cache/generic/names

# ---- pdftoppm renders gallery thumbnails (page one to PNG). Late layer: keeps the TeX cache.
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*

COPY --chmod=0755 compile.sh /usr/local/bin/compile
COPY VERSION /etc/latex-compiler-version

# luaotfload reads its font name database from the baked system cache (read-only) and
# only writes lookup caches into the per-job tmpfs.
ENV HOME=/tmp/home \
    TEXMFVAR=/tmp/home/texmf-var \
    TEXMFCACHE=/opt/texlive/texmf-var:/tmp/home/texmf-var \
    TEXMFCONFIG=/tmp/home/texmf-config \
    PAR_GLOBAL_TEMP=/var/cache/biber \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8
USER 1000:1000
WORKDIR /work
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/compile"]
CMD ["--help"]
