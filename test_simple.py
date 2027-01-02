# Test f-string processing with {{ ... }} replacement
extra_js = '{{ tab: "scout" }}'
processed = extra_js.replace('{{', '{').replace('}}', '}')
result = f'const x = {processed};'
print('Result:', result)

# Test with nested braces
extra_js2 = '{{ classList: {{ add() }}, remove() {{}}, contains() {{ return false; }} }}'
processed2 = extra_js2.replace('{{', '{').replace('}}', '}')
result2 = f'const x = {processed2};'
print('Result2:', result2)

# Test the reverse: what if the test code uses { } directly?
extra_js3 = '{ tab: "scout" }'
processed3 = extra_js3.replace('{{', '{').replace('}}', '}')
result3 = f'const x = {processed3};'
print('Result3:', result3)
