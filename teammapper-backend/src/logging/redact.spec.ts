import { redactLogValue, redactText } from './redact'

const MAP_ID = '11111111-1111-4111-8111-111111111111'
const SECRET = '22222222-2222-4222-8222-222222222222'

describe('redactText', () => {
  it('removes every UUID', () => {
    expect(redactText(`map ${MAP_ID}, arrow ${MAP_ID}:${SECRET}`)).toBe(
      'map [redacted], arrow [redacted]:[redacted]'
    )
  })

  it('removes a UUID in upper case', () => {
    expect(redactText('ABCDEFAB-1111-4111-8111-111111111111')).toBe(
      '[redacted]'
    )
  })

  it('removes the given secrets', () => {
    expect(redactText('Incorrect key sk-fake-key', ['sk-fake-key'])).toBe(
      'Incorrect key [redacted]'
    )
  })

  it('removes the content of a data URL', () => {
    expect(redactText('src "data:image/png;base64,AAAA" failed')).toBe(
      'src "[data URL]" failed'
    )
  })

  it('cuts very long text', () => {
    expect(redactText('x'.repeat(8010))).toBe(
      `${'x'.repeat(8000)}... [10 more characters]`
    )
  })
})

describe('redactLogValue', () => {
  it('keeps the stack of an error and drops its other fields', () => {
    const error = Object.assign(new Error(`Map ${MAP_ID} failed`), {
      parameters: ['a private node name'],
    })
    const result = redactLogValue(error)

    expect(result).toContain('Error: Map [redacted] failed\n    at ')
    expect(result).not.toContain('a private node name')
  })

  it('keeps the top-level fields of a plain object alone', () => {
    class MmpMap {
      name = 'a private map name'
    }
    expect(
      redactLogValue({
        id: MAP_ID,
        count: 2,
        modificationSecret: 'not-a-uuid',
        map: new MmpMap(),
        options: { name: 'private' },
        nodes: ['private', 'private'],
      })
    ).toEqual({
      id: '[redacted]',
      count: 2,
      modificationSecret: '[redacted]',
      map: '[MmpMap]',
      options: '[Object]',
      nodes: '[Array(2)]',
    })
  })

  it('does not hand a function to Nest, which would call it', () => {
    expect(redactLogValue(() => MAP_ID)).not.toContain(MAP_ID)
  })
})
