#!/usr/bin/env python3
"""
RataZero — Official NBP Monthly Interest Rate Sync Script.

Fetches official Polish central bank data directly from static.nbp.pl (zero
third-party dependencies; pure Python 3 standard library):
  1. NBP base reference rate XML:
     https://static.nbp.pl/dane/stopy/stopy_procentowe.xml
  2. NBP harmonized MFI interest rate statistics (XLSX):
     https://static.nbp.pl/dane/statystyka/inne/stopy_proc_pl_srdW.xlsx

Writes:
  - data/nbp-rates.json  (canonical JSON dataset)
  - js/nbp-data.js       (zero-latency global bundle compatible with file:// and GitHub Pages)
"""

import datetime
import io
import json
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_JSON_PATH = ROOT_DIR / "data" / "nbp-rates.json"
OUT_JS_PATH = ROOT_DIR / "js" / "nbp-data.js"

NBP_BASE_RATES_XML_URL = "https://static.nbp.pl/dane/stopy/stopy_procentowe.xml"
NBP_STATS_XLSX_URL = "https://static.nbp.pl/dane/statystyka/inne/stopy_proc_pl_srdW.xlsx"
NBP_SOURCE_PAGE_URL = (
    "https://nbp.pl/statystyka-i-sprawozdawczosc/"
    "statystyka-monetarna-i-finansowa/statystyka-stop-procentowych/"
)

HTTP_TIMEOUT_SECONDS = 30
HTTP_HEADERS = {"User-Agent": "RataZero-NBP-Sync/1.0 (+https://github.com)"}

SPREADSHEET_NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
REL_ID_ATTR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
EXCEL_EPOCH = datetime.date(1899, 12, 30)

MIN_VALID_RATE_PCT = 0.0
MAX_VALID_RATE_PCT = 35.0
DATE_COLUMN_START_INDEX = 7  # Column G in NBP OPN sheets

# Immutable ECB/NBP MIR series codes found in Column F ("fakt") of stopy_proc_pl_srdW.xlsx
SERIES_SPEC = {
    "mortgageNewPure": {
        "sheet": "4 OPN2PLN",
        "code": "M_7;AC:A,BCS:2250,BI:A2C,BRS:S1,CT:PLN,DTM:R,F:M,IBC:NN,MO:A,RA:PL",
    },
    "mortgageVariable": {
        "sheet": "2 OPN_PLN",
        "code": "M_7;AC:A,BCS:2250,BI:A2C,BRS:S1,CT:PLN,DTM:R,F:M,IBC:N,MO:D,RA:PL",
    },
    "mortgageFixedOver1Y": {
        "sheet": "2 OPN_PLN",
        "code": "M_7;AC:A,BCS:2250,BI:A2C,BRS:S1,CT:PLN,DTM:R,F:M,IBC:N,MO:K,RA:PL",
    },
    "mortgageAllWithReneg": {
        "sheet": "2 OPN_PLN",
        "code": "M_7;AC:A,BCS:2250,BI:A2C,BRS:S1,CT:PLN,DTM:R,F:M,IBC:N,MO:A,RA:PL",
    },
    "mortgageRrso": {
        "sheet": "2 OPN_PLN",
        "code": "M_7;AC:A,BCS:2250,BI:A2C,BRS:S1,CT:PLN,DTM:C,F:M,IBC:N,MO:A,RA:PL",
    },
    "consumerNewPure": {
        "sheet": "4 OPN2PLN",
        "code": "M_7;AC:A,BCS:2250,BI:A2B,BRS:S1,CT:PLN,DTM:R,F:M,IBC:NN,MO:A,RA:PL",
    },
    "consumerRrso": {
        "sheet": "2 OPN_PLN",
        "code": "M_7;AC:A,BCS:2250,BI:A2B,BRS:S1,CT:PLN,DTM:C,F:M,IBC:N,MO:A,RA:PL",
    },
}


def fetch_bytes(url: str) -> bytes:
    req = urllib.request.Request(url, headers=HTTP_HEADERS)
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SECONDS) as resp:
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status} while fetching {url}")
        return resp.read()


def parse_pl_decimal(raw: str) -> float:
    return round(float(raw.strip().replace(",", ".")), 2)


def validate_rate(label: str, val: float) -> float:
    if not (MIN_VALID_RATE_PCT < val < MAX_VALID_RATE_PCT):
        raise ValueError(f"Out-of-bounds rate for {label}: {val}")
    return round(val, 2)


def parse_nbp_base_rates(xml_bytes: bytes) -> dict:
    root = ET.fromstring(xml_bytes.decode("utf-8-sig"))
    published_date = root.attrib.get("data_publikacji", "")

    ref_el = None
    for pos in root.findall(".//pozycja"):
        if pos.attrib.get("id") == "ref":
            ref_el = pos
            break

    if ref_el is None:
        raise RuntimeError("Could not locate 'ref' (Stopa referencyjna) in NBP XML.")

    ref_rate = validate_rate("nbpReferenceRate", parse_pl_decimal(ref_el.attrib["oprocentowanie"]))
    return {
        "referenceRatePct": ref_rate,
        "effectiveDate": ref_el.attrib.get("obowiazuje_od", published_date),
        "publishedDate": published_date,
        "trend": ref_el.attrib.get("trend", ""),
    }


def col_letters_to_index(col: str) -> int:
    idx = 0
    for ch in col:
        idx = idx * 26 + (ord(ch.upper()) - ord("A") + 1)
    return idx


def excel_serial_to_ym(raw_serial: str) -> str:
    serial = int(round(float(raw_serial)))
    dt = EXCEL_EPOCH + datetime.timedelta(days=serial)
    return dt.strftime("%Y-%m")


def read_shared_strings(zf: zipfile.ZipFile) -> list:
    if "xl/sharedStrings.xml" not in zf.namelist():
        return []
    root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    t_tag = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t"
    return ["".join(t.text or "" for t in si.iter(t_tag)) for si in root.findall("s:si", SPREADSHEET_NS)]


def read_sheet_cells(zf: zipfile.ZipFile, target_path: str, shared_strings: list) -> dict:
    root = ET.fromstring(zf.read(target_path))
    rows = {}
    for row_el in root.findall(".//s:sheetData/s:row", SPREADSHEET_NS):
        r_idx = int(row_el.attrib.get("r", 0))
        cells = {}
        for c_el in row_el.findall("s:c", SPREADSHEET_NS):
            ref = c_el.attrib.get("r", "")
            col = "".join(ch for ch in ref if ch.isalpha())
            cell_type = c_el.attrib.get("t", "")
            v_el = c_el.find("s:v", SPREADSHEET_NS)
            if v_el is None or v_el.text is None:
                continue
            val = shared_strings[int(v_el.text)] if cell_type == "s" else v_el.text
            cells[col] = val
        if cells:
            rows[r_idx] = cells
    return rows


def extract_latest_series_observation(rows: dict, series_code: str, label: str) -> dict:
    header_row = rows.get(2, {})
    date_cols = []
    for col, raw_val in header_row.items():
        col_num = col_letters_to_index(col)
        if col_num < DATE_COLUMN_START_INDEX:
            continue
        try:
            ym = excel_serial_to_ym(raw_val)
            date_cols.append((col_num, col, ym))
        except ValueError:
            continue
    date_cols.sort(key=lambda item: item[0])

    if not date_cols:
        raise RuntimeError(f"No monthly date columns found when parsing {label}")

    target_row = None
    for cells in rows.values():
        if str(cells.get("F", "")).strip() == series_code:
            target_row = cells
            break

    if target_row is None:
        raise RuntimeError(f"Series code not found in NBP workbook for {label}: {series_code}")

    observations = []
    for _, col, ym in date_cols:
        raw = target_row.get(col)
        if raw is None:
            continue
        try:
            num = float(raw)
        except ValueError:
            continue
        # NBP stores percentage rates as decimal fractions (e.g. 0.0605 -> 6.05%)
        pct = num * 100.0 if num < 1.0 else num
        observations.append((ym, validate_rate(label, pct)))

    if not observations:
        raise RuntimeError(f"No numeric observations found for {label}")

    latest_ym, latest_val = observations[-1]
    prev_ym, prev_val = observations[-2] if len(observations) >= 2 else (None, None)
    return {
        "period": latest_ym,
        "ratePct": latest_val,
        "prevPeriod": prev_ym,
        "prevRatePct": prev_val,
    }


def parse_nbp_stats_workbook(xlsx_bytes: bytes) -> dict:
    with zipfile.ZipFile(io.BytesIO(xlsx_bytes)) as zf:
        shared_strings = read_shared_strings(zf)
        wb = ET.fromstring(zf.read("xl/workbook.xml"))
        rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        rel_map = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
        sheet_paths = {
            sh.attrib["name"]: "xl/" + rel_map[sh.attrib[REL_ID_ATTR]].lstrip("/")
            for sh in wb.findall(".//s:sheet", SPREADSHEET_NS)
        }

        parsed_sheets = {}
        needed_sheets = {spec["sheet"] for spec in SERIES_SPEC.values()}
        for sheet_name in needed_sheets:
            if sheet_name not in sheet_paths:
                raise RuntimeError(f"Expected sheet '{sheet_name}' missing from NBP workbook")
            parsed_sheets[sheet_name] = read_sheet_cells(zf, sheet_paths[sheet_name], shared_strings)

    results = {}
    for key, spec in SERIES_SPEC.items():
        results[key] = extract_latest_series_observation(
            parsed_sheets[spec["sheet"]],
            spec["code"],
            key,
        )
    return results


def build_payload(base_rates: dict, series: dict) -> dict:
    mortgage_period = series["mortgageNewPure"]["period"]
    consumer_period = series["consumerNewPure"]["period"]

    return {
        "source": "Narodowy Bank Polski (NBP)",
        "sourceUrl": NBP_SOURCE_PAGE_URL,
        "dataPeriod": mortgage_period,
        "baseRates": base_rates,
        "mortgage": {
            "period": mortgage_period,
            "newLoansPct": series["mortgageNewPure"]["ratePct"],
            "newLoansPrevPct": series["mortgageNewPure"]["prevRatePct"],
            "variablePct": series["mortgageVariable"]["ratePct"],
            "fixedOver1YPct": series["mortgageFixedOver1Y"]["ratePct"],
            "allWithRenegPct": series["mortgageAllWithReneg"]["ratePct"],
            "rrsoPct": series["mortgageRrso"]["ratePct"],
        },
        "consumer": {
            "period": consumer_period,
            "newLoansPct": series["consumerNewPure"]["ratePct"],
            "newLoansPrevPct": series["consumerNewPure"]["prevRatePct"],
            "rrsoPct": series["consumerRrso"]["ratePct"],
        },
    }


def write_outputs(payload: dict) -> None:
    OUT_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_JS_PATH.parent.mkdir(parents=True, exist_ok=True)

    json_text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    OUT_JSON_PATH.write_text(json_text, encoding="utf-8")

    js_text = (
        "/**\n"
        " * Auto-generated by scripts/fetch_nbp_rates.py from official static.nbp.pl data.\n"
        " * Do not edit manually; updated automatically via GitHub Actions.\n"
        " */\n"
        "(function initNbpData(global) {\n"
        "    'use strict';\n"
        "    global.RataZeroNbpData = " + json_text.rstrip() + ";\n"
        "})(window);\n"
    )
    OUT_JS_PATH.write_text(js_text, encoding="utf-8")


def main() -> int:
    xml_bytes = fetch_bytes(NBP_BASE_RATES_XML_URL)
    xlsx_bytes = fetch_bytes(NBP_STATS_XLSX_URL)

    base_rates = parse_nbp_base_rates(xml_bytes)
    series = parse_nbp_stats_workbook(xlsx_bytes)
    payload = build_payload(base_rates, series)
    write_outputs(payload)

    print(
        f"NBP sync OK | period={payload['dataPeriod']} | "
        f"ref={payload['baseRates']['referenceRatePct']}% | "
        f"mortgageNew={payload['mortgage']['newLoansPct']}% "
        f"(var={payload['mortgage']['variablePct']}%, fixed={payload['mortgage']['fixedOver1YPct']}%, "
        f"RRSO={payload['mortgage']['rrsoPct']}%) | "
        f"consumerNew={payload['consumer']['newLoansPct']}%"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
