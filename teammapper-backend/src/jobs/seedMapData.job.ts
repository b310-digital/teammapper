import { NestFactory } from '@nestjs/core'
import { MapsService } from '../map/services/maps.service'
import { JobsModule } from './jobs.module'
import { Logger } from '@nestjs/common'
import { ClientMap, IMmpClientNode } from '@teammapper/shared'
import * as crypto from 'crypto'

const createNode = (
  isRoot: boolean,
  parentId: string,
  x: number,
  y: number
): IMmpClientNode => {
  return {
    colors: {
      name: '#000000',
      background: '#FF0000',
      branch: '#000000',
    },
    coordinates: { x: x, y: y },
    font: {
      style: '',
      size: 10,
      weight: 'bold',
    },
    id: crypto.randomUUID(),
    image: {
      src: '',
      size: 0,
    },
    k: 0,
    protected: false,
    name: 'Seed Data',
    parent: parentId,
    isRoot: isRoot,
    link: {},
  }
}

const createMap = (uuid: string, nodes: IMmpClientNode[]): ClientMap => {
  return {
    uuid,
    lastModified: new Date(),
    lastAccessed: new Date(),
    createdAt: new Date(),
    deleteAfterDays: 30,
    data: nodes,
    arrows: [],
    deletedAt: new Date(),
    options: { fontMaxSize: 10, fontIncrement: 5, fontMinSize: 10 },
  }
}

// Keeps Nest's default logger: this development job prints the id of the map
// it created, so the developer can open the map.
async function bootstrap() {
  const application = await NestFactory.createApplicationContext(JobsModule)

  const logger = new Logger('TaskRunner')
  const mapsService = application.get(MapsService)

  logger.log('--- Creating map ... ---')

  const rootNode: IMmpClientNode = createNode(true, '', 0, 0)
  const childNode: IMmpClientNode = createNode(false, rootNode.id, 150, 150)
  const secondChildNode: IMmpClientNode = createNode(
    false,
    childNode.id,
    250,
    250
  )
  const thirdChildNode: IMmpClientNode = createNode(
    false,
    childNode.id,
    350,
    350
  )
  const fourthChildNode: IMmpClientNode = createNode(
    false,
    childNode.id,
    450,
    450
  )
  const fifthChildNode: IMmpClientNode = createNode(
    false,
    childNode.id,
    550,
    550
  )
  // updateMap replaces the nodes of an existing map, so create the map first.
  const map = await mapsService.createEmptyMap()
  const mapData: ClientMap = createMap(map.id, [
    rootNode,
    childNode,
    secondChildNode,
    thirdChildNode,
    fourthChildNode,
    fifthChildNode,
  ])
  await mapsService.updateMap(mapData)

  logger.log(`--- Map created with id ${mapData.uuid} ---`)

  logger.log('--- Finished creating map ---')

  await application.close()
  process.exit(0)
}

bootstrap().catch((error) => {
  const logger = new Logger('TaskRunner')
  logger.error(
    `Job failed: ${error instanceof Error ? error.message : String(error)}`
  )
  process.exit(1)
})
