// Draws the switchyard TUI's frames inside a full-window pane and sends keys and the region's size back
// to the hooks module, which relays them to `scripts/switchyard.mjs --serve`.
import type { ClientModule, JsonValue } from 'claude-code'

type Run = [string, number]
type Style = [string | null, boolean, boolean, boolean]
export type TuiFrame = { styles: Style[]; lines: Run[][] } | null
type Local = { size: string; listening: true }

const Tui: ClientModule<JsonValue, Local> = (props, surface) => {
  const { Box, Text } = surface.elements
  const frame = props as TuiFrame
  const size = `${surface.columns}x${surface.rows}`
  if (!surface.state) {
    surface.onKey(k => surface.post({ key: k.key, ...(k.ctrl && { ctrl: true }), ...(k.shift && { shift: true }) }))
    // a left click on a tree row opens that agent's chat; on a tab label, that tab
    surface.onPointer(p => {
      if (p.type === 'down' && (p.button ?? 'left') === 'left') surface.post({ click: [p.x, p.y] })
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
            const [color, bold, dim, inverse] = frame.styles[id] ?? [null, false, false, false]
            return (
              <Text color={color ?? undefined} bold={bold} dimColor={dim} inverse={inverse}>
                {text}
              </Text>
            )
          })}
        </Text>
      ))}
    </Box>
  )
}

export default Tui
