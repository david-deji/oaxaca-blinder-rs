#!/usr/bin/env python3
"""Synthetic pay data for the pay-gap page tests. Deterministic, no real employee data.

Usage: gen_data.py --rows N --out file.csv [--french]
Columns: id, salary, gender (F/M), years, education, department (4 levels), grade (3 levels).
--french writes the same rows with accented headers, ';' as the separator and ',' as the decimal.
"""
import argparse
import random

DEPTS = ["Finance", "Operations", "Ventes", "TI"]
GRADES = ["A", "B", "C"]


def rows(n, seed=20261203):
    rnd = random.Random(seed)
    out = []
    for i in range(n):
        gender = "F" if rnd.random() < 0.48 else "M"
        years = round(rnd.uniform(0, 30), 1)
        edu = rnd.choice([12, 14, 16, 16, 18, 20])
        dept = rnd.choice(DEPTS)
        grade = rnd.choice(GRADES)
        base = 38000 + 1600 * edu + 900 * years + 3500 * DEPTS.index(dept) + 5000 * GRADES.index(grade)
        # women sit lower in the better-paid departments and a further gap remains unexplained
        if gender == "F":
            base -= 2500 + 1500 * (DEPTS.index(dept) > 1)
        salary = round(base + rnd.gauss(0, 6000), 2)
        out.append((f"E{100000 + i}", salary, gender, years, edu, dept, grade))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", type=int, required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--french", action="store_true")
    a = ap.parse_args()
    data = rows(a.rows)
    if a.french:
        header = ["id", "salaire", "genre", "années", "scolarité", "département", "échelon"]
        sep = ";"
        fmtnum = lambda x: str(x).replace(".", ",")
    else:
        header = ["id", "salary", "gender", "years", "education", "department", "grade"]
        sep = ","
        fmtnum = str
    with open(a.out, "w", encoding="utf-8", newline="") as f:
        f.write(sep.join(header) + "\n")
        for r in data:
            f.write(sep.join([r[0], fmtnum(r[1]), r[2], fmtnum(r[3]), str(r[4]), r[5], r[6]]) + "\n")


if __name__ == "__main__":
    main()
