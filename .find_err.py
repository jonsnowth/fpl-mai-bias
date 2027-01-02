import subprocess

lines = open("static/tabs/seasonwrapped.js", encoding="utf-8").read().splitlines(keepends=True)

def fails(n):
    with open(".prefix.js", "w", encoding="utf-8") as f:
        f.writelines(lines[:n])
    r = subprocess.run(["node", "--check", ".prefix.js"], capture_output=True)
    return r.returncode != 0, r.stderr.decode("utf-8", "ignore")

first = None
for n in range(1, len(lines) + 1, 25):
    f, err = fails(n)
    if f:
        first = n
        break
print("first failing block end:", first)
if first:
    for n in range(max(1, first - 24), first + 1):
        f, err = fails(n)
        if f:
            print("first failing line:", n)
            print("".join(lines[max(0, n - 6):n]))
            print("ERR:", err.splitlines()[0] if err else "")
            break
