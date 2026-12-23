import { Logger } from '@nestjs/common'
import AppDataSource from '../data-source'
import { installRedactingLogger } from '../logging/redactingLogger'

/**
 * Runs the pending TypeORM migrations against the configured database. The
 * production entrypoint runs this job before it starts the server, so the
 * image needs no package manager and no path into the TypeORM package.
 */
async function migrate() {
  installRedactingLogger()
  const logger = new Logger('TaskRunner')
  await AppDataSource.initialize()

  logger.log('--- Running migrations ... ---')
  const migrations = await AppDataSource.runMigrations()
  migrations.forEach((migration) => logger.log(`Ran ${migration.name}`))
  logger.log(`--- Finished migrations: ${migrations.length} ran ---`)

  await AppDataSource.destroy()
  // Like the TypeORM CLI: an open handle must not keep the entrypoint from
  // starting the server.
  process.exit(0)
}

migrate().catch((error) => {
  const logger = new Logger('TaskRunner')
  logger.error(
    `Migration failed: ${error instanceof Error ? error.message : String(error)}`
  )
  process.exit(1)
})
