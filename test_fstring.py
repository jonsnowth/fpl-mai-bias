def node_boot(extra_js):
    return f'''
import {{ assert }} from "node:assert";
const ctx = {{
  console, setTimeout: () => 0, clearTimeout: () => {{}}, setInterval: () => 0, clearInterval: () => {{}},
}};
ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
const loadOrder = ["core/ui-helpers.js"];
for (const rel of loadOrder) vm.runInContext(read(rel), ctx, {{ filename: rel }});
{extra_js}
console.log("OK");
process.exit(0);
'''

# Test with simple extra_js
extra = '{{ tab: "scout", sub: "watchlist" }}';
result = node_boot(extra)
print('=== RESULT ===')
print(result)
print('=== END ===')
