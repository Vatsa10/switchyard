// Draws the switchyard TUI's frames inside a full-window pane and sends keys and the region's size back
// to the hooks module, which relays them to `scripts/switchyard.mjs --serve`.
import type { ClientModule, JsonValue } from 'claude-code'

type Run = [string, number]
type Style = [string | null, boolean, boolean, boolean, string?] // the last is a file link's href
export type TuiFrame = { styles: Style[]; lines: Run[][] } | null
type Local = { size: string; listening: true }

const Tui: ClientModule<JsonValue, Local> = (props, surface) => {
  const { Box, Text, Link } = surface.elements
  const frame = props as TuiFrame
  const size = `${surface.columns}x${surface.rows}`
  if (!surface.state) {
    surface.onKey(k => surface.post({ key: k.key, ...(k.ctrl && { ctrl: true }), ...(k.shift && { shift: true }) }))
    // a left click on a tree row opens that agent's chat; on a tab label, that tab
    let last = { at: 0, x: -9, y: -9 } // the previous press, to spot a double-click
    surface.onPointer(p => {
      if (p.type === 'down' && (p.button ?? 'left') === 'left') {
        const now = Date.now()
        const isDouble = now - last.at < 450 && p.y === last.y && Math.abs(p.x - last.x) <= 2
        last = { at: now, x: p.x, y: p.y }
        // double-click, or Ctrl/Alt+click, opens the file under the pointer; Cmd+click is the terminal's, on the Link
        if (isDouble || p.ctrl || p.alt) surface.post({ open: [p.x, p.y] })
        else surface.post({ click: [p.x, p.y] })
      }
      else if (p.type === 'move' && !p.button) surface.post({ hover: [p.x, p.y] }) // one post per frame at most
      else if (p.type === 'leave') surface.post({ leave: true })
    })
  }
  if (surface.columns > 0 && surface.state?.size !== size) {
    surface.post({ size: [surface.columns, surface.rows] })
    surface.setState({ size, listening: true })
  }
  if (!frame) {
    return (
      <Box flexDirection="column" backgroundColor="#000000" flexGrow={1}>
        <Text color="claude">✻ switchyard starting…</Text>
      </Box>
    )
  }
  return (
    <Box flexDirection="column" backgroundColor="#000000" flexGrow={1}>
      {frame.lines.map(runs => (
        <Text wrap="truncate-end">
          {runs.map(([text, id]) => {
            const [color, bold, dim, inverse, href] = frame.styles[id] ?? [null, false, false, false]
            const run = (
              <Text color={color ?? undefined} bold={bold} dimColor={dim} inverse={inverse}>
                {text}
              </Text>
            )
            // an OSC 8 span: Cmd+click opens the file in the editor, as in the standalone TUI
            return href ? <Link href={href}>{run}</Link> : run
          })}
        </Text>
      ))}
    </Box>
  )
}

export default Tui
