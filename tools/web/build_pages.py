"""Build the static Pixel Bloom site from the shared renderer and bundled scenes."""
import argparse
import json
from pathlib import Path
import re
from shutil import copyfile

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / 'PixelBloom'
WEB_FILES = ('index.html', 'preview.css', 'preview.js', 'browser.js', 'three-bundle.js', 'three-LICENSE.txt')


def scene_catalog():
    pattern = r'Puzzle\(id: ("[^"]+"), title: ("(?:[^"\\]|\\.)+").*?rows: \[(.*?)\], palette: \[(.*?)\]\)'
    scenes = []
    for source in ('Puzzle.swift', 'CharacterScenes.swift'):
        swift = (APP / source).read_text(encoding='utf-8')
        matches = re.findall(pattern, swift, re.S)
        if len(matches) != swift.count('Puzzle(id: "'):
            raise ValueError(f'Could not read every scene in {source}')
        for raw_id, title, grid, paint in matches:
            scene_id = json.loads(raw_id)
            rows = re.findall(r'"([.0-9A-Z]+)"', grid)
            palette = [
                {'id': int(number), 'name': json.loads(name), 'hex': int(color, 16)}
                for number, name, color in re.findall(
                    r'PaintColor\(id: (\d+), name: ("(?:[^"\\]|\\.)+"), hex: 0x([0-9A-Fa-f]+)\)', paint
                )
            ]
            if not rows or any(len(row) != len(rows[0]) for row in rows):
                raise ValueError(f'Invalid grid for {scene_id}')
            ids = {color['id'] for color in palette}
            used = {int(cell, 36) for row in rows for cell in row if cell != '.'}
            if not used or used != ids or len(ids) != len(palette):
                raise ValueError(f'Invalid palette for {scene_id}')
            group = (
                'Pusheen' if scene_id.startswith('character-pusheen-')
                else 'Sanrio characters' if source == 'CharacterScenes.swift'
                else 'Detailed scenes' if scene_id.endswith('-64-v1')
                else 'Little pictures'
            )
            scenes.append({'id': scene_id, 'title': json.loads(title), 'rows': rows,
                           'palette': palette, 'group': group})
    if len({scene['id'] for scene in scenes}) != len(scenes):
        raise ValueError('Scene IDs must be unique')
    return scenes


def build(output):
    scenes = scene_catalog()
    output.mkdir(parents=True, exist_ok=True)
    for filename in WEB_FILES:
        copyfile(APP / 'Web' / filename, output / filename)
    (output / 'scenes.json').write_text(json.dumps(scenes, ensure_ascii=False), encoding='utf-8')
    (output / '.nojekyll').touch()
    print(f'Built {len(scenes)} scenes in {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    build(parser.parse_args().output)
