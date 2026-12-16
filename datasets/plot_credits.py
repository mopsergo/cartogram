"""Abspann-Tafeln: Datengrundlage je Lauf (16:9, dunkel, Schrift Jost).

Je Lauf eine Tafel 1920×1080 mit Text (links) und drei Feldern zur
Zusammensetzung (rechts), alle auf die Länder und Jahre des Laufs
beschränkt:
  A  Quellen je Größe und Zeitraum
  B  Kartenländer mit Energiewert, nach Quelle
  C  Zeitliche Auflösung: Anteil der Länder nach Abstand der
     eigenständigen Werte (Stützjahre), Bevölkerung und Energie
Dazu eine Markdown-Datei mit denselben Texten zum Weiterverwenden.

Methode der Stützjahre wie in plot_data_composition.py.
Schrift: statische Jost-Schnitte in ~/.local/share/fonts/jost.
Aufruf: python datasets/plot_credits.py [Ausgabeordner]
"""
import sys
import textwrap
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.patches import Patch
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
CSV = ROOT / "datasets/merged_population_energy_1820_2025.csv"
PIPE = ROOT / "ultragram/cartogram-pipeline/data/intermediate"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else \
    Path.home() / "Documents/abspann_daten"
OUT.mkdir(parents=True, exist_ok=True)

# Farben wie in der App (Hintergrund, Panel, Text) und die Quellenfarben
# des Datenzusammensetzungs-Diagramms
BG, PANEL, BORDER = "#0d1117", "#141a24", "#2c3646"
TEXT, MUTED = "#e6edf3", "#8b98a9"
MAL, OWID = "#3d8ff0", "#f47230"
CLS = [("jährlich", 1, 1, "#7fd9c6"), ("2–9 Jahre", 2, 9, "#2fae94"),
       ("10 Jahre", 10, 10, "#1b6f60"), ("> 10 Jahre", 11, 10**4, "#123f38")]

for f in (Path.home() / ".local/share/fonts/jost").glob("*.ttf"):
    font_manager.fontManager.addfont(str(f))
plt.rcParams.update({
    "font.family": "Jost", "font.size": 15,
    "text.color": TEXT, "axes.labelcolor": MUTED,
    "xtick.color": MUTED, "ytick.color": MUTED,
    "axes.edgecolor": BORDER, "axes.facecolor": BG,
    "axes.spines.top": False, "axes.spines.right": False,
    "axes.spines.left": False, "hatch.linewidth": 1.2,
})

csv = pd.read_csv(CSV)

# ------------------------------------------------------------- Texte
QUELLEN_BEV = (
    "1820–1964: Paolo Malanima, World Energy Consumption 1820–2020 "
    "(Revision 2022), Tabelle P2. Ab 1965: Our World in Data nach "
    "UN World Population Prospects 2024; 2024–2025 mittlere UN-Projektion.")
QUELLEN_EN_WELT = (
    "1820–1964: Malanima, Tabelle A13, einschließlich traditioneller "
    "Biomasse (Brennholz, Futter für Arbeitstiere). Ab 1965: Our World in "
    "Data, Primärenergie nach Energy Institute Statistical Review of World "
    "Energy (2026) und EIA, kommerzielle Energie ohne traditionelle Biomasse. "
    "Für 20 Länder ohne OWID-Wert 1965–1979 gilt dort der Malanima-Wert.")
QUELLEN_EN_EU = (
    "1820–1964: Malanima, Tabelle A13, einschließlich traditioneller "
    "Biomasse. Ab 1965: Our World in Data, Primärenergie nach Energy "
    "Institute Statistical Review of World Energy (2026) und EIA, "
    "kommerzielle Energie ohne traditionelle Biomasse.")
AUFLOESUNG = (
    "Alle Reihen liegen jährlich vor. Malanima-Bevölkerung: bis 1949 "
    "Stützjahre im Abstand von zehn oder mehr Jahren, dazwischen linear "
    "interpoliert, ab 1950 jährlich. Malanima-Energie: bis 1959 zehnjährlich, "
    "ab 1960 überwiegend jährlich. OWID: jährlich.")
NACHFOLGE = (
    "Nachfolgestaaten der UdSSR, Jugoslawiens und der Tschechoslowakei "
    "tragen vor Beginn ihrer eigenen Reihe den Pro-Kopf-Wert des "
    "Gesamtstaats (UdSSR: 1965–1984).")
KARTE = ("Karte: Natural Earth 1:110m, Equal-Earth-Projektion. "
         "Fläche unverzerrt, Farbe = Energieverbrauch pro Kopf, "
         "Höhe = Bevölkerungsanteil.")

EU_LAENDER = (
    "Albanien, Belarus, Belgien, Bosnien und Herzegowina, Bulgarien, "
    "Dänemark, Deutschland, Estland, Finnland, Frankreich, Griechenland, "
    "Irland, Island, Italien, Kroatien, Lettland, Litauen, Luxemburg, "
    "Moldau, Montenegro, Niederlande, Nordmazedonien, Norwegen, Österreich, "
    "Polen, Portugal, Rumänien, {rus}Schweden, Schweiz, Serbien, Slowakei, "
    "Slowenien, Spanien, Tschechien, Ukraine, Ungarn, Vereinigtes Königreich.")


def eu_text(rus: bool, y0: int) -> list[tuple[str, str]]:
    n = 38 if rus else 37
    land = EU_LAENDER.format(rus="Russland (gesamt), " if rus else "")
    return [
        ("Länder", f"{n} europäische Länder: {land} Nicht enthalten: "
         "Türkei, Zypern, Kaukasus und Kleinstaaten ohne eigene Kartengeometrie. "
         "Bevölkerungsanteil = Anteil an der Bevölkerung dieser Länder."),
        ("Bevölkerung", QUELLEN_BEV.replace("1820–1964", f"{y0}–1964")),
        ("Energieverbrauch", QUELLEN_EN_EU.replace("1820–1964", f"{y0}–1964")
         + " Bis 1964 liegen Werte für 20 Länder vor; ab 1965 kommen "
         + ("Russland, " if rus else "")
         + "Belarus, Ukraine, Moldau, die baltischen Staaten, Tschechien, "
         "Slowakei, Luxemburg und Island hinzu, ab 1980 Albanien und die "
         "Nachfolgestaaten Jugoslawiens. 2025: Für {carry} Länder gilt der "
         "Wert von 2024. "
         + ("Für Russland gibt es bei Malanima keine Energiereihe. " if rus else "")
         + NACHFOLGE),
        ("Zeitliche Auflösung", AUFLOESUNG),
    ]


RUNS = [
    dict(run="merged", file="welt_1820_2025",
         title="Welt 1820–2025", y0=1820,
         text=[
             ("Länder", "166 Länder der Weltkarte; Kleinstaaten ohne eigene "
              "Kartengeometrie und Gebiete ohne eigene Zeile (z. B. Taiwan, "
              "Hongkong, Kosovo) bilden zusammen den Rest der Welt."),
             ("Bevölkerung", QUELLEN_BEV),
             ("Energieverbrauch", QUELLEN_EN_WELT + " Grau: Land ohne Energiewert. "
              "2025: Für {carry} Länder gilt der Wert von 2024. " + NACHFOLGE),
             ("Zeitliche Auflösung", AUFLOESUNG),
         ]),
    dict(run="merged_europe", file="europa_mit_russland_1820_2025",
         title="Europa mit Russland 1820–2025", y0=1820, text=eu_text(True, 1820)),
    dict(run="merged_europe_norus", file="europa_ohne_russland_1820_2025",
         title="Europa ohne Russland 1820–2025", y0=1820, text=eu_text(False, 1820)),
    dict(run="merged_europe_1920", file="europa_mit_russland_1920_2025",
         title="Europa mit Russland 1920–2025", y0=1920, text=eu_text(True, 1920)),
    dict(run="merged_europe_norus_1920", file="europa_ohne_russland_1920_2025",
         title="Europa ohne Russland 1920–2025", y0=1920, text=eu_text(False, 1920)),
]


# ------------------------------------------------------------- Daten
def coverage(run: str, years: np.ndarray) -> tuple[pd.DataFrame, int, list[str]]:
    """Kartenländer je Jahr mit Energiewert, nach Quelle."""
    d = pd.read_parquet(PIPE / run / "canonical.parquet")
    d = d[~d.is_other_world]
    m = d.merge(csv[["Country", "Year", "Source_energy"]],
                left_on=["country_name", "year"], right_on=["Country", "Year"],
                how="left")
    has = m.energy_consumption.notna()
    src = m.Source_energy
    prev = m[m.year == 2024].set_index("entity_id").per_capita_energy_consumption
    carried = (m.year == 2025) & has & \
        np.isclose(m.per_capita_energy_consumption, m.entity_id.map(prev))
    cat = np.select(
        [has & (src == "malanima") & (m.year < 1965),
         has & (src == "malanima") & (m.year >= 1965),
         has & carried, has & (src == "owid")],
        ["mal", "gap", "carry", "owid"], "none")
    t = pd.crosstab(m.year, cat).reindex(years, fill_value=0)
    for k in ["mal", "gap", "owid", "carry"]:
        if k not in t:
            t[k] = 0
    return t, d.entity_id.nunique(), sorted(d.country_name.unique())


def local_spacing(df: pd.DataFrame, col: str, src_col: str,
                  tol: dict[str, float]) -> pd.DataFrame:
    """Abstand der Stützjahre je Land und Jahr (vgl. plot_data_composition)."""
    rows = []
    for _, g in df.sort_values("Year").groupby("Country"):
        g = g[g[col].notna() & (g[col] > 0)]
        v, y = g[col].to_numpy(), g.Year.to_numpy()
        src = g[src_col].to_numpy()
        if len(v) < 2:
            continue
        anchor = np.ones(len(v), bool)
        for i in range(1, len(v) - 1):
            if y[i + 1] - y[i - 1] != 2:
                continue
            t = tol.get(src[i], 0.0)
            anchor[i] = abs(2 * v[i] - v[i - 1] - v[i + 1]) > t + 1e-6 * abs(v[i])
        idx = np.flatnonzero(anchor)
        last = 1
        for k in range(len(idx) - 1):
            gap = y[idx[k + 1]] - y[idx[k]]
            last = gap
            for yy in range(y[idx[k]], y[idx[k + 1]]):
                rows.append((yy, gap))
        rows.append((y[-1], last))
    return pd.DataFrame(rows, columns=["year", "gap"])


# ------------------------------------------------------------- Zeichnen
def wrap(s: str, width: int) -> str:
    return textwrap.fill(s, width=width, break_on_hyphens=False)


def draw(cfg: dict) -> dict:
    y0, y1 = cfg["y0"], 2025
    years = np.arange(y0, y1 + 1)
    cov, n, names = coverage(cfg["run"], years)
    sub = csv[csv.Country.isin(names) & csv.Year.between(y0, y1)]
    # Stützjahre über die ganze Reihe bestimmen (Ränder des Ausschnitts
    # sonst als Stützjahr gezählt), dann auf den Zeitraum beschränken
    full = csv[csv.Country.isin(names)]
    sp_pop = local_spacing(full, "Population", "Source_population",
                           {"malanima": 200.0, "owid": 1.0})
    sp_en = local_spacing(full, "Energy_consumption", "Source_energy",
                          {"malanima": 2e-4, "owid": 1e-9})
    sp_pop = sp_pop[sp_pop.year.between(y0, y1)]
    sp_en = sp_en[sp_en.year.between(y0, y1)]
    carry = int(cov.carry.loc[2025])
    tot = cov[["mal", "gap", "owid", "carry"]].sum(axis=1)
    gapfill = sub[(sub.Source_energy == "malanima") & (sub.Year >= 1965)] \
        .Country.nunique()

    fig = plt.figure(figsize=(19.2, 10.8), dpi=100, facecolor=BG)
    fig.text(0.04, 0.93, "Datengrundlage", fontsize=22, color=MUTED,
             fontweight="medium")
    fig.text(0.04, 0.865, cfg["title"], fontsize=46, fontweight="semibold")

    # Text links
    y = 0.79
    for head, body in cfg["text"]:
        body = body.format(carry=carry)
        fig.text(0.04, y, head.upper(), fontsize=13, color=MUTED,
                 fontweight="semibold")
        y -= 0.008
        w = wrap(body, 92)
        fig.text(0.04, y, w, fontsize=14, va="top", linespacing=1.3)
        y -= 0.0228 * (w.count("\n") + 1) + 0.03
    assert y > 0.06, f"Text zu lang: {cfg['title']}"
    fig.text(0.04, 0.035, KARTE, fontsize=13, color=MUTED)

    # Felder rechts
    L, R = 0.575, 0.965
    axA = fig.add_axes([L, 0.68, R - L, 0.12])
    axB = fig.add_axes([L, 0.37, R - L, 0.19])
    axC = fig.add_axes([L, 0.20, R - L, 0.075])
    axD = fig.add_axes([L, 0.085, R - L, 0.075])

    def title(ax, s):
        ax.set_title(s, loc="left", fontsize=16, fontweight="medium", pad=10)

    # A Quellen
    title(axA, "Quellen")
    H = 0.6
    a0 = max(y0, 1820)
    segs = {1: [(a0, 1964, MAL, False), (1965, 2023, OWID, False),
                (2024, 2025, OWID, True)],
            0: [(a0, 1964, MAL, False), (1965, 2024, OWID, False)]
            + ([(2025, 2025, OWID, True)] if carry else [])}
    for row, ss in segs.items():
        for a, b, c, hatch in ss:
            axA.add_patch(plt.Rectangle(
                (a, row - H / 2), b + 1 - a, H, facecolor=BG if hatch else c,
                edgecolor=c, hatch="////" if hatch else None, lw=0))
        axA.text(a0 + 2, row, "Malanima", va="center", fontsize=13,
                 color="white", fontweight="medium")
        axA.text(1967, row, "Our World in Data", va="center", fontsize=13,
                 color="white", fontweight="medium")
    if gapfill:
        axA.add_patch(plt.Rectangle((1965, -H / 2), 15, H * 0.35,
                      facecolor=BG, edgecolor=MAL, hatch="////", lw=0))
    axA.set_yticks([1, 0], ["Bevölkerung", "Energie pro Kopf"])
    axA.tick_params(axis="y", length=0, labelsize=14, labelcolor=TEXT)
    axA.tick_params(axis="x", length=0, labelsize=13)
    axA.set_ylim(-0.5, 1.5)
    axA.spines["bottom"].set_visible(False)

    # B Abdeckung
    title(axB, f"Länder mit Energiewert (von {n})")
    base = np.zeros(len(years))
    for s, c, h in [(cov.mal, MAL, False), (cov.gap, MAL, True),
                    (cov.owid, OWID, False), (cov.carry, OWID, True)]:
        s = s.to_numpy()
        axB.fill_between(years, base, base + s, step="mid",
                         facecolor=BG if h else c, edgecolor=c if h else "none",
                         hatch="////" if h else None, lw=0)
        base = base + s
    axB.axhline(n, color=MUTED, lw=1, ls=(0, (4, 3)))
    axB.set_ylim(0, n * 1.18)
    axB.yaxis.grid(True, color=BORDER, lw=0.8)
    axB.set_axisbelow(True)
    axB.tick_params(labelsize=13, length=0)
    for yr in sorted({y0, 1964, 1965, 1980, 2025}):
        v = int(tot.loc[yr])
        dx = -1 if yr == 1964 else 1
        axB.text(yr + dx, v + n * 0.025, str(v), fontsize=13,
                 ha="right" if dx < 0 else "left", va="bottom")

    # C/D Auflösung
    def res(ax, sp, label):
        ax.set_title(label, loc="left", fontsize=14, color=MUTED, pad=6)
        cnt = sp.groupby("year").size().reindex(years)
        base = np.zeros(len(years))
        for _, lo, hi, col in CLS:
            k = sp[(sp.gap >= lo) & (sp.gap <= hi)].groupby("year").size() \
                .reindex(years, fill_value=0)
            share = (100 * k / cnt).fillna(0).to_numpy()
            ax.fill_between(years, base, base + share, step="mid",
                            facecolor=col, lw=0)
            base = base + share
        ax.set_ylim(0, 100)
        ax.set_yticks([0, 100], ["0", "100 %"])
        ax.tick_params(labelsize=12, length=0)
    res(axC, sp_pop, "Abstand der Stützjahre · Bevölkerung (Anteil der Länder)")
    res(axD, sp_en, "Abstand der Stützjahre · Energie (Anteil der Länder)")
    axC.set_xticks([])
    axB.set_xticks([])
    for ax in (axA, axB, axC, axD):
        ax.set_xlim(y0, y1 + 1)
    step = 20 if y0 < 1900 else 10
    axD.set_xticks(range(y0, 2026, step))
    axA.set_xticks(range(y0, 2026, step))
    axD.tick_params(axis="x", labelsize=13)

    # Legenden
    fig.legend(handles=[
        Patch(facecolor=MAL, label="Malanima"),
        Patch(facecolor=OWID, label="Our World in Data"),
        Patch(facecolor=BG, edgecolor=MUTED, hatch="////",
              label="ergänzt (Lückenfüllung, Projektion, fortgeschrieben)"),
    ], loc="lower left", bbox_to_anchor=(L - 0.004, 0.595), ncol=3, frameon=False,
        fontsize=13, handlelength=1.4, columnspacing=1.6)
    fig.legend(handles=[Patch(facecolor=c, label=nm) for nm, _, _, c in CLS],
               title=None,
               loc="lower left", bbox_to_anchor=(L - 0.004, 0.29), ncol=4,
               frameon=False, fontsize=13, handlelength=1.4, alignment="left")

    out = OUT / f"{cfg['file']}.png"
    fig.savefig(out, dpi=100, facecolor=BG)
    plt.close(fig)
    return dict(n=n, carry=carry, gapfill=gapfill,
                cov={yr: int(tot.loc[yr]) for yr in sorted({y0, 1964, 1965, 1980, 2025})},
                out=out)


md = ["# Abspann: Datengrundlage je Lauf", "",
      "Texte der Abspann-Tafeln (erzeugt mit `datasets/plot_credits.py`).", ""]
for cfg in RUNS:
    info = draw(cfg)
    print(cfg["run"], info)
    md += [f"## {cfg['title']}", "", f"![{cfg['title']}]({info['out'].name})", ""]
    for head, body in cfg["text"]:
        md += [f"**{head}.** {body.format(carry=info['carry'])}", ""]
    md += [f"*Länder mit Energiewert: "
           + ", ".join(f"{y}: {v}" for y, v in info["cov"].items())
           + f" (von {info['n']}).*", ""]
(OUT / "abspann_daten.md").write_text("\n".join(md), encoding="utf-8")
print(OUT)
