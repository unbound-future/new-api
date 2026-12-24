/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
// OOXML contains a small, fixed set of ASCII paths. Keep each XML stream
// under backpressure; only the compressed parts survive between sheets.
export async function archive(
  parts: Record<string, string | AsyncIterable<string>>
) {
  const files: Blob[] = []
  const directory: Blob[] = []
  let offset = 0
  const encoder = new TextEncoder()
  for (const [name, content] of Object.entries(parts)) {
    const source = typeof content === 'string' ? [content] : content
    const gzip = new CompressionStream('gzip')
    const pending = new Response(gzip.readable).blob()
    const writer = gzip.writable.getWriter()
    try {
      for await (const chunk of source) {
        await writer.write(encoder.encode(chunk))
      }
      await writer.close()
    } catch (error) {
      await writer.abort().catch(() => {})
      await pending.catch(() => {})
      throw error
    }
    const compressed = await pending
    // Gzip with no optional fields wraps raw ZIP deflate in a ten-byte
    // header and an eight-byte CRC32/ISIZE trailer. Reuse both checksums.
    const flags = new Uint8Array(await compressed.slice(0, 4).arrayBuffer())
    if (flags[2] !== 8 || flags[3] !== 0) {
      throw new Error('Unsupported gzip header')
    }
    const body = compressed.slice(10, -8)
    const footer = new DataView(await compressed.slice(-8).arrayBuffer())
    const header = (central: boolean) => {
      const view = new DataView(new ArrayBuffer(central ? 46 : 30))
      const start = central ? 6 : 4
      view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true)
      if (central) {
        view.setUint16(4, 20, true)
        view.setUint32(42, offset, true)
      }
      view.setUint16(start, 20, true)
      view.setUint16(start + 4, 8, true)
      view.setUint16(start + 8, 33, true) // 1980-01-01
      view.setUint32(start + 10, footer.getUint32(0, true), true)
      view.setUint32(start + 14, body.size, true)
      view.setUint32(start + 18, footer.getUint32(4, true), true)
      view.setUint16(start + 22, name.length, true)
      return new Blob([view.buffer, name])
    }
    const local = header(false)
    files.push(local, body)
    directory.push(header(true))
    offset += local.size + body.size
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, directory.length, true)
  end.setUint16(10, directory.length, true)
  end.setUint32(
    12,
    directory.reduce((n, b) => n + b.size, 0),
    true
  )
  end.setUint32(16, offset, true)
  return new Blob([...files, ...directory, end.buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}
