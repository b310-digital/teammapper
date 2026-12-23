import { NestFactory } from '@nestjs/core'
import AppModule from './app.module'
import configService from './config.service'
import { GlobalExceptionFilter } from './filters/global-exception.filter'
import { Logger } from '@nestjs/common'
import { NestExpressApplication } from '@nestjs/platform-express'
import { join } from 'path'
import {
  installRedactingLogger,
  RedactingLogger,
} from './logging/redactingLogger'
import { retentionNotice } from './map/utils/retentionNotice'

async function bootstrap() {
  installRedactingLogger(configService.getLogLevels())
  const logger = new Logger('Main Process')

  // Process-level handlers for uncaught errors - anything that happens outside of NestJS, such as type errors.
  // This is only logged server-side so we log the whole stack for better review.
  // The logger redacts it.
  process.on('warning', (warning) => {
    logger.warn(`${warning.name}: ${warning.message}`)
  })

  process.on('unhandledRejection', (reason: unknown) => {
    const stack =
      reason instanceof Error ? reason.stack : 'No stack trace available'
    logger.error('Unhandled Rejection. Stack trace: ', stack)
  })

  // Without this handler, Node prints every field of the error to stderr, such
  // as the SQL parameters of a failed query. It exits with 1, as Node does.
  process.on('uncaughtException', (error: unknown) => {
    logger.error(error)
    process.exit(1)
  })

  const app = await NestFactory.create<NestExpressApplication>(AppModule)

  // Runs the onModuleDestroy hooks on SIGTERM, which persist the open maps
  app.enableShutdownHooks()

  app.useGlobalFilters(new GlobalExceptionFilter())

  // WS_TRUST_PROXY also decides whether req.ip comes from X-Forwarded-For, so
  // the upload rate limit and the WebSocket limiter key on the same IP. Left
  // off, Express keeps its default and reads the socket address.
  const trustProxy = configService.getTrustProxy()
  if (trustProxy !== false) app.set('trust proxy', trustProxy)

  app.useStaticAssets(join(__dirname, '..', 'client/browser/assets'), {
    prefix: '/assets/',
    setHeaders: (res, path) => {
      if (path.match(/\.(png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot|map)$/)) {
        res.setHeader('Cache-Control', 'public, max-age=86400')
      }
    },
  })

  // A logger of its own, so the line also appears when LOG_LEVEL hides `log`,
  // as the `warn` default of docker-compose-prod.yml does.
  new RedactingLogger('Retention').log(
    retentionNotice(new Date(), configService.deleteAfterDays())
  )

  await app.listen(configService.getPort())
}
bootstrap()
