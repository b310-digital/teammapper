import { ConsoleLogger, Logger } from '@nestjs/common'
import { installRedactingLogger } from './redactingLogger'

const MAP_ID = '11111111-1111-4111-8111-111111111111'

describe('installRedactingLogger', () => {
  let output: string

  beforeEach(() => {
    output = ''
    const capture = (chunk: string | Uint8Array): boolean => {
      output += chunk.toString()
      return true
    }
    jest.spyOn(process.stdout, 'write').mockImplementation(capture)
    jest.spyOn(process.stderr, 'write').mockImplementation(capture)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    Logger.overrideLogger(new ConsoleLogger())
  })

  it('redacts the lines of a logger created before the install', () => {
    const logger = new Logger('Test')
    installRedactingLogger()

    logger.log(`Evicted Y.Doc for map ${MAP_ID}`)

    expect(output).toContain('Evicted Y.Doc for map [redacted]')
    expect(output).not.toContain(MAP_ID)
  })

  it('redacts a stack passed next to the message', () => {
    installRedactingLogger()

    new Logger('Test').error('Failed', new Error(`Map ${MAP_ID}`).stack)

    expect(output).toContain('Error: Map [redacted]')
    expect(output).not.toContain(MAP_ID)
  })

  it('prints an error object without its SQL parameters', () => {
    installRedactingLogger()
    const error = Object.assign(new Error('query failed'), {
      parameters: ['a private node name'],
    })

    new Logger('Test').error(error)
    new Logger('Test').error('Handler failed: ', error)

    expect(output.match(/Error: query failed/g)).toHaveLength(2)
    expect(output).not.toContain('a private node name')
  })

  it('keeps to the given log levels', () => {
    installRedactingLogger(['error', 'warn'])

    new Logger('Test').log('hidden')
    new Logger('Test').warn('shown')

    expect(output).toContain('shown')
    expect(output).not.toContain('hidden')
  })
})
