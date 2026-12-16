"""Diagramm: Zusammensetzung der kombinierten Daten 1820–2025.

Fünf Felder mit gemeinsamer Zeitachse:
  A  Quellen je Größe und Zeitraum (Bevölkerung, Energie pro Kopf)
  B  Welt: Kartenländer mit Energiewert, nach Quelle (166 Kartenländer)
  C  Europa (mit Russland): dasselbe für die 38 Länder der Europa-Läufe
  D/E Zeitliche Auflösung: Abstand der eigenständigen Werte (Stützjahre);
     Werte auf der Geraden zwischen Vor- und Folgejahr gelten als
     interpoliert. Energie wird an der Gesamtenergie (Mtoe) geprüft –
     pro Kopf ist der Quotient zweier Geraden und selbst nicht linear.

Eingaben: datasets/merged_population_energy_1820_2025.csv (Quellenspalten)
und die canonical.parquet der Läufe merged / merged_europe (Kartenländer).
Aufruf: python datasets/plot_data_composition.py [Ausgabe-Stamm]
"""
import sys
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
    Path.home() / "Documents/datenzusammensetzung"

# Farben (validierte Kategorienpalette, Plätze 1/2) und Texttöne
MAL, OWID = "#257de0", "#f47230"
INK, INK2, GRID = "#191919", "#666666", "#e6e6e6"

for f in (Path.home() / ".local/share/fonts/clash-grotesk").glob("*.ttf"):
    font_manager.fontManager.addfont(str(f))
plt.rcParams.update({
    "font.family": "Clash Grotesk", "font.size": 11,
    "text.color": INK, "axes.labelcolor": INK2,
    "xtick.color": INK2, "ytick.color": INK2,
    "axes.edgecolor": GRID, "axes.spines.top": False,
    "axes.spines.right": False, "axes.spines.left": False,
})

csv = pd.read_csv(CSV)
Y0, Y1 = 1820, 2025
years = np.arange(Y0, Y1 + 1)


def coverage(run: str) -> tuple[pd.DataFrame, int]:
    """Kartenländer je Jahr mit Energiewert, nach Quelle."""
    d = pd.read_parquet(PIPE / run / "canonical.parquet")
    d = d[~d.is_other_world]
    m = d.merge(csv[["Country", "Year", "Source_energy", "Per_capita_energy_consumption"]],
                left_on=["country_name", "year"], right_on=["Country", "Year"], how="left")
    has = m.energy_consumption.notna()
    src = m.Source_energy
    # 2025: Wert aus 2024 fortgeschrieben (EIA-Reihe endet 2024)
    prev = m[m.year == 2024].set_index("entity_id").per_capita_energy_consumption
    carried = (m.year == 2025) & has & \
        np.isclose(m.per_capita_energy_consumption, m.entity_id.map(prev))
    cat = np.select(
        [has & (src == "malanima") & (m.year < 1965),
         has & (src == "malanima") & (m.year >= 1965),
         has & carried,
         has & (src == "owid")],
        ["mal", "gap", "carry", "owid"], "none")
    t = pd.crosstab(m.year, cat).reindex(years, fill_value=0)
    for k in ["mal", "gap", "owid", "carry"]:
        if k not in t:
            t[k] = 0
    return t, d.entity_id.nunique()


def local_spacing(col: str, src_col: str, tol: dict[str, float]) -> pd.DataFrame:
    """Lokaler Abstand eigenständiger Werte (Jahre), je Land und Jahr.

    Ein Wert gilt als interpoliert, wenn er (im Rahmen der Rundung)
    auf der Geraden zwischen Vor- und Folgejahr liegt. Stützjahre =
    alle übrigen Werte plus Reihenanfang/-ende. Jedes Jahr erhält die
    Länge des Stützstellen-Intervalls, in dem es liegt (Stützjahr
    zählt zum folgenden Intervall). 1 = echte Jahreswerte."""
    rows = []
    for _, g in csv.sort_values("Year").groupby("Country"):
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
            lin = abs(2 * v[i] - v[i - 1] - v[i + 1]) <= t + 1e-6 * abs(v[i])
            anchor[i] = not lin
        idx = np.flatnonzero(anchor)
        for k in range(len(idx) - 1):
            gap = y[idx[k + 1]] - y[idx[k]]
            for yy in range(y[idx[k]], y[idx[k + 1]]):
                rows.append((yy, gap))
        rows.append((y[-1], rows[-1][1] if rows else 1))
    return pd.DataFrame(rows, columns=["year", "gap"])


world, n_world = coverage("merged")
eur, n_eur = coverage("merged_europe")
# Rundungstoleranz der zweiten Differenz je Quelle: Malanima-Bevölkerung
# interpoliert und auf 100 Personen gerundet (bis 200), Malanima-Energie
# (Mtoe) auf 4 Nachkommastellen (bis 2e-4). UN-/OWID-Werte: streng.
sp_pop = local_spacing("Population", "Source_population",
                       {"malanima": 200.0, "owid": 1.0})
sp_en = local_spacing("Energy_consumption", "Source_energy",
                      {"malanima": 2e-4, "owid": 1e-9})

fig, axs = plt.subplots(
    5, 1, figsize=(11, 13), sharex=True,
    gridspec_kw={"height_ratios": [1.0, 1.6, 1.3, 1.0, 1.0], "hspace": 0.45})
fig.subplots_adjust(left=0.13, right=0.86, top=0.885, bottom=0.06)
fig.suptitle("Anikagramm: Zusammensetzung der Daten 1820–2025",
             x=0.13, y=0.985, ha="left", fontsize=17, fontweight="medium")
fig.text(0.13, 0.955, "Alle Reihen liegen im Jahresraster vor; Felder D/E zeigen, "
         "wie dicht die eigenständigen Werte darin liegen.",
         fontsize=11, color=INK2)


def panel_title(ax, letter, text):
    ax.set_title(f"{letter}  {text}", loc="left", fontsize=12.5,
                 fontweight="medium", pad=8)


# A – Quellen
ax = axs[0]
panel_title(ax, "A", "Quellen")
H = 0.62
bars = {
    1: [(1820, 1964, MAL, None, "Malanima WEC, Tab. P2"),
        (1965, 2023, OWID, None, "OWID · UN WPP 2024"),
        (2024, 2025, OWID, "////", "")],
    0: [(1820, 1964, MAL, None, "Malanima WEC, Tab. A13 (inkl. Biomasse)"),
        (1965, 1979, MAL, "////", ""),
        (1965, 2024, OWID, None, "OWID · EI + EIA (ohne Biomasse)"),
        (2025, 2025, OWID, "////", "")],
}
for row, segs in bars.items():
    for a, b, col, hatch, lab in segs:
        if hatch and a == 1965 and b == 1979:   # Lückenfüllung: halbe Höhe unten
            ax.add_patch(plt.Rectangle((a, row - H / 2), b + 1 - a, H * 0.38,
                         facecolor="white", edgecolor=MAL, hatch=hatch, lw=0, zorder=3))
            continue
        ax.add_patch(plt.Rectangle((a, row - H / 2), b + 1 - a, H,
                     facecolor=col if not hatch else "white",
                     edgecolor=col, hatch=hatch, lw=0 if not hatch else 0,
                     zorder=2))
        if lab:
            ax.text(a + 2, row + (0.06 if row == 0 else 0), lab, va="center",
                    fontsize=10 if a < 1965 else 9, color="white", zorder=4)
ax.set_yticks([1, 0], ["Bevölkerung", "Energie pro Kopf"])
ax.tick_params(axis="y", length=0, labelsize=11, labelcolor=INK)
ax.set_ylim(-0.55, 1.55)
ax.annotate("UN-Projektion 2024–25", xy=(2024.5, 1 + H / 2), xytext=(1990, 1.5),
            fontsize=9.5, color=INK2, ha="right", va="center",
            arrowprops=dict(arrowstyle="-", color=INK2, lw=0.8))
ax.annotate("Lückenfüllung Malanima 1965–79 (20 Länder)", xy=(1972, -H / 2),
            xytext=(1955, -0.52), fontsize=9.5, color=INK2, ha="right", va="center",
            arrowprops=dict(arrowstyle="-", color=INK2, lw=0.8))
ax.annotate("2025: Wert 2024 fortgeschrieben", xy=(2025.5, H / 2), xytext=(2014, 0.5),
            fontsize=9.5, color=INK2, ha="right", va="center",
            arrowprops=dict(arrowstyle="-", color=INK2, lw=0.8))
ax.spines["bottom"].set_visible(False)
ax.tick_params(axis="x", length=0)


# B/C – Abdeckung
def coverage_panel(ax, t, n, letter, label):
    panel_title(ax, letter, f"{label}: Länder mit Energiewert (von {n} Kartenländern)")
    x = years
    stack = [t.mal, t.gap, t.owid, t.carry]
    cols = [MAL, "white", OWID, "white"]
    hatches = [None, "////", None, "////"]
    edges = [MAL, MAL, OWID, OWID]
    base = np.zeros(len(x))
    for s, c, h, e in zip(stack, cols, hatches, edges):
        s = s.to_numpy()
        ax.fill_between(x, base, base + s, step="mid", facecolor=c,
                        edgecolor=e if h else "none", hatch=h, lw=0)
        base = base + s
    ax.axhline(n, color=INK2, lw=1, ls=(0, (4, 3)))
    ax.text(1822, n, f"{n} Kartenländer", va="bottom", fontsize=9.5, color=INK2)
    ax.set_ylim(0, n * 1.15)
    ax.yaxis.grid(True, color=GRID, lw=0.8)
    ax.set_axisbelow(True)
    tot = t[["mal", "gap", "owid", "carry"]].sum(axis=1)
    for yr in (1820, 1964, 1965, 1980, 2025):
        v = int(tot.loc[yr])
        dx = -1.5 if yr in (1964,) else 1.5
        ax.text(yr + dx, v + n * 0.02, str(v), fontsize=9.5,
                ha="right" if dx < 0 else "left", va="bottom", color=INK)
    ax.set_ylabel("Länder")
    c25 = int(t.carry.loc[2025])
    if c25:
        ax.annotate(f"2025: {c25} davon\nfortgeschrieben", xy=(2025.5, n * 0.3),
                    xytext=(2028, n * 0.3), fontsize=9.5, color=INK2, va="center",
                    annotation_clip=False,
                    arrowprops=dict(arrowstyle="-", color=INK2, lw=0.8))


coverage_panel(axs[1], world, n_world, "B", "Welt")
coverage_panel(axs[2], eur, n_eur, "C", "Europa mit Russland")

# D/E – zeitliche Auflösung: Länder nach Abstand ihrer Stützjahre
CLS = [("jährlich", 1, 1, "#00594a"), ("2–9 Jahre", 2, 9, "#00a888"),
       ("10 Jahre", 10, 10, "#7fd9c6"), ("> 10 Jahre", 11, 10**4, "#d3f2eb")]


def resolution_panel(ax, sp, letter, label):
    panel_title(ax, letter, f"Zeitliche Auflösung {label}: "
                "Abstand der Stützjahre (Anteil der Länder)")
    tot = sp.groupby("year").size().reindex(years)
    base = np.zeros(len(years))
    for name, lo, hi, col in CLS:
        n = sp[(sp.gap >= lo) & (sp.gap <= hi)].groupby("year").size() \
            .reindex(years, fill_value=0)
        share = (100 * n / tot).fillna(0).to_numpy()
        ax.fill_between(years, base, base + share, step="mid",
                        facecolor=col, edgecolor="white", lw=0.6)
        base = base + share
    ax.set_ylim(0, 100)
    ax.set_yticks([0, 50, 100])
    ax.set_ylabel("%")


resolution_panel(axs[3], sp_pop, "D", "Bevölkerung")
resolution_panel(axs[4], sp_en, "E", "Energie")
axs[3].legend(handles=[Patch(facecolor=c, label=n) for n, _, _, c in CLS],
              loc="upper left", bbox_to_anchor=(1.01, 1.0), frameon=False,
              fontsize=10, title="Abstand", title_fontsize=10, alignment="left")
ax = axs[4]
ax.text(2025, -0.42, "Stützjahr = eigenständiger Wert (nicht auf der Geraden zwischen "
        "Vor- und Folgejahr); dazwischen linear interpoliert.",
        fontsize=9, color=INK2, ha="right", transform=ax.get_xaxis_transform())
ax.set_xlim(Y0, Y1 + 1)
ax.set_xticks(range(1820, 2030, 20))

fig.legend(handles=[
    Patch(facecolor=MAL, label="Malanima"),
    Patch(facecolor="white", edgecolor=MAL, hatch="////", label="Malanima, Lückenfüllung"),
    Patch(facecolor=OWID, label="OWID"),
    Patch(facecolor="white", edgecolor=OWID, hatch="////", label="OWID, Projektion/fortgeschrieben"),
], loc="upper left", bbox_to_anchor=(0.13, 0.945), ncol=4, frameon=False, fontsize=10)

for ext in ("png", "svg"):
    fig.savefig(f"{OUT}.{ext}", dpi=200, facecolor="white")
print(f"{OUT}.png / .svg")
print("Welt", world.loc[[1820, 1964, 1965, 1979, 1980, 2024, 2025]].to_string())
print("Europa", eur.loc[[1820, 1964, 1965, 1980, 2025]].to_string())
for nm, sp in (("Bev", sp_pop), ("Energie", sp_en)):
    g = sp.groupby("year").gap
    print(nm, {y: (g.median().loc[y], round(float((sp[sp.year == y].gap == 1).mean()), 2))
              for y in (1820, 1850, 1900, 1925, 1945, 1955, 1964, 1966, 2000)})
