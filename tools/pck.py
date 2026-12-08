#!/usr/bin/env python3
"""Minimal Godot 4 PCK (format v2-v4) lister/extractor."""
import struct, sys, os

def read_pck(path):
    b = open(path, 'rb').read()
    if b[:4] != b'GDPC':
        raise SystemExit('not a pck')
    pos = 4
    version, major, minor, patch = struct.unpack_from('<4I', b, pos); pos += 16
    flags, = struct.unpack_from('<I', b, pos); pos += 4
    file_base, = struct.unpack_from('<Q', b, pos); pos += 8
    if version in (3, 4):
        dir_offset, = struct.unpack_from('<Q', b, pos); pos += 8
    else:
        pos += 64
        dir_offset, = struct.unpack_from('<Q', b, len(b) - 8)
    count, = struct.unpack_from('<I', b, dir_offset)
    p = dir_offset + 4
    entries = []
    for _ in range(count):
        sl, = struct.unpack_from('<I', b, p); p += 4
        name = b[p:p+sl].rstrip(b'\x00').decode('utf-8', 'replace'); p += sl
        ofs, size = struct.unpack_from('<QQ', b, p); p += 16
        md5 = b[p:p+16]; p += 16
        eflags, = struct.unpack_from('<I', b, p); p += 4
        entries.append((name, file_base + ofs, size, md5.hex(), eflags))
    return dict(version=version, engine=f'{major}.{minor}.{patch}', flags=flags,
                file_base=file_base, dir_offset=dir_offset, entries=entries)

def main():
    pck = read_pck(sys.argv[1])
    ents = pck['entries']
    print(f"engine={pck['engine']} fmt=v{pck['version']} flags={pck['flags']} files={len(ents)}")
    if len(sys.argv) == 2:
        for name, ofs, size, md5, fl in ents:
            print(f'{size:>10}  {fl:>3}  {name}')
        return
    out = sys.argv[2]
    for name, ofs, size, md5, fl in ents:
        dst = os.path.join(out, name)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(sys.argv[1], 'rb') as f:
            f.seek(ofs); data = f.read(size)
        open(dst, 'wb').write(data)

if __name__ == '__main__':
    main()
