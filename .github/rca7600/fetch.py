import base64, hashlib, pathlib, re, subprocess
lock = pathlib.Path('source/pnpm-lock.yaml').read_text()
for spec in ('gray-matter@4.0.3 kind-of@6.0.3 section-matter@1.0.0 strip-bom-string@1.0.0 js-yaml@3.15.2 argparse@1.0.10 esprima@4.0.1 sprintf-js@1.0.3 extend-shallow@2.0.1 is-extendable@0.1.1').split():
    name, version = spec.split('@')
    digest = re.search(r'^  '+re.escape(spec)+r':\n    resolution: \{integrity: sha512-([^}]+)\}', lock, re.M)[1]
    data = subprocess.check_output(['curl','-fsS','--max-time','45',f'https://registry.npmjs.org/{name}/-/{name}-{version}.tgz'])
    if hashlib.sha512(data).digest() != base64.b64decode(digest,validate=True): raise ValueError()
    target = pathlib.Path('node_modules') / name
    target.mkdir(parents=True)
    subprocess.run(['tar','-xz','--strip-components=1','-C',target],input=data,check=True)
