import type { AddressInfo } from 'node:net'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { useTemporaryDirectories } from 'utilful/cli/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadOpenAPIDocument } from '../../src/openapi/load'
import { currentDir } from '../utils'

const fixturesDir = path.join(currentDir, 'fixtures')
const multiFileRoot = path.join(fixturesDir, 'multi-file/root.yaml')
const createDirectory = useTemporaryDirectories()

describe('loadOpenAPIDocument', () => {
  let server: ReturnType<typeof createServer>
  let baseURL: string

  beforeAll(async () => {
    server = createServer(async (request, response) => {
      try {
        const content = await readFile(
          path.join(fixturesDir, new URL(request.url!, 'http://localhost').pathname),
        )
        response.end(content)
      } catch {
        response.statusCode = 404
        response.end()
      }
    })
    await new Promise<void>((resolve) => server.listen(0, resolve))
    baseURL = `http://localhost:${(server.address() as AddressInfo).port}`
  })

  afterAll(() => {
    server.close()
  })

  describe('sources', () => {
    it('resolves a relative path against rootDir', async () => {
      const document = await loadOpenAPIDocument('test-echo-api-schema.yml', {
        rootDir: fixturesDir,
      })

      expect(document.info.title).toBe('Test Echo API')
    })

    it('reads a file: URL', async () => {
      const document = await loadOpenAPIDocument(
        pathToFileURL(path.join(fixturesDir, 'pet-store-api-schema.json')).href,
      )

      expect(document.info.title).toBe('Swagger Petstore - OpenAPI 3.0')
    })

    it('fetches an http URL and resolves its relative refs against it', async () => {
      const document = await loadOpenAPIDocument(new URL('/multi-file/root.yaml', baseURL))

      expect(Object.keys(document.components!.schemas!)).toContain('pet-2')
    })

    it('bundles an in-memory object without changing it', async () => {
      const source = {
        openapi: '3.0.3',
        info: { title: 'In-Memory API', version: '1.0.0' },
        paths: {},
        components: {
          schemas: {
            Tag: { $ref: './multi-file/schemas/tag.yaml' },
          },
        },
      }

      const document = await loadOpenAPIDocument(source, { rootDir: fixturesDir })

      expect(document.components!.schemas!.Tag).toEqual({ $ref: '#/components/schemas/tag' })
      expect(source.components.schemas.Tag).toEqual({ $ref: './multi-file/schemas/tag.yaml' })
    })

    it('awaits an async function', async () => {
      const document = await loadOpenAPIDocument(async () => ({
        openapi: '3.2.0',
        info: { title: 'Deferred API', version: '1.0.0' },
      }))

      expect(document.info.title).toBe('Deferred API')
    })
  })

  describe('bundling', () => {
    it('hoists external components under the names Redocly 1.x gives them', async () => {
      const { components } = await loadOpenAPIDocument(multiFileRoot)

      expect(Object.keys(components!.schemas!)).toEqual([
        'Id',
        'Error',
        'pet',
        'owner',
        'tag',
        'cat',
        'Dog',
        'animal',
        'errors_Error',
        'pet-2',
      ])
      expect(Object.keys(components!.parameters!)).toEqual(['PetId'])
      expect(Object.keys(components!.responses!)).toEqual(['Error', 'responses_Error'])
    })

    it('rewrites refs of a cross-file cycle and back to the root document', async () => {
      const { components } = await loadOpenAPIDocument(multiFileRoot)
      const { pet, owner } = components!.schemas! as Record<string, any>

      expect(pet.properties.id).toEqual({ $ref: '#/components/schemas/Id' })
      expect(pet.properties.owner).toEqual({ $ref: '#/components/schemas/owner' })
      expect(owner.properties.pets.items).toEqual({ $ref: '#/components/schemas/pet' })
    })

    it('rewrites discriminator mapping values that point into other files', async () => {
      const { components } = await loadOpenAPIDocument(multiFileRoot)
      const { animal } = components!.schemas! as Record<string, any>

      expect(animal.discriminator.mapping).toEqual({
        cat: '#/components/schemas/cat',
        dog: '#/components/schemas/Dog',
      })
    })

    it('bundles the refs in OpenAPI 3.2 components.mediaTypes', async () => {
      const { components } = await loadOpenAPIDocument(
        {
          openapi: '3.2.0',
          info: { title: 'Media Types', version: '1.0.0' },
          components: {
            mediaTypes: {
              Tag: {
                schema: { $ref: './multi-file/schemas/tag.yaml' },
              },
            },
          },
        },
        { rootDir: fixturesDir },
      )

      expect(components!.mediaTypes!.Tag).toEqual({
        schema: { $ref: '#/components/schemas/tag' },
      })
    })

    it('leaves the refs in an OpenAPI 3.1 components.mediaTypes as they are', async () => {
      const { components } = await loadOpenAPIDocument(
        {
          openapi: '3.1',
          info: { title: 'Media Types', version: '1.0.0' },
          components: {
            mediaTypes: {
              Tag: {
                schema: { $ref: './multi-file/schemas/tag.yaml' },
              },
            },
          },
        },
        { rootDir: fixturesDir },
      )

      expect(components!.mediaTypes!.Tag).toEqual({
        schema: { $ref: './multi-file/schemas/tag.yaml' },
      })
    })

    it('keeps the siblings of an OpenAPI 3.1 $ref', async () => {
      const { paths } = (await loadOpenAPIDocument(multiFileRoot)) as Record<string, any>

      expect(
        paths['/owners'].get.responses['200'].content['application/json'].schema.items,
      ).toEqual({
        $ref: '#/components/schemas/owner',
        description: 'An owner with their pets',
      })
    })

    it('keeps a YAML date as the string it is written as', async () => {
      const { info } = await loadOpenAPIDocument(multiFileRoot)

      expect(info.version).toBe('2024-01-01')
    })

    it('merges the mappings a YAML << key lists under the explicit keys, the earlier mapping winning', async () => {
      const directory = createDirectory({
        'merge.yaml': [
          'openapi: 3.1.0',
          'info: { title: Merge, version: "1" }',
          'paths: {}',
          'components:',
          '  schemas:',
          '    Id: &id',
          '      type: string',
          '      description: An identifier',
          '    Code: &code',
          '      type: integer',
          '      format: int32',
          '    LegacyId:',
          '      description: A legacy identifier',
          '      <<: [*id, *code]',
          '',
        ].join('\n'),
      })

      const { components } = await loadOpenAPIDocument(path.join(directory, 'merge.yaml'))

      expect(components!.schemas!.LegacyId).toEqual({
        type: 'string',
        format: 'int32',
        description: 'A legacy identifier',
      })
    })

    it('inlines a referenced .sh file as text', async () => {
      const { paths } = (await loadOpenAPIDocument(multiFileRoot)) as Record<string, any>

      expect(paths['/pets/{id}'].get['x-codeSamples'][0].source).toBe(
        'curl https://api.example.com/pets/1\n',
      )
    })

    it('hoists a component under its unescaped name and escapes it in the rewritten ref', async () => {
      const directory = createDirectory({
        'other.yaml': [
          'schema: { type: string }',
          '/pets: { get: { responses: { 200: { content: { application/json: { schema: { type: integer } } } } } } }',
          '100%: { type: number }',
        ].join('\n'),
      })
      const source = createDocument({
        String: { $ref: './other.yaml#/schema' },
        Count: { $ref: './other.yaml#/~1pets/get/responses/200/content/application~1json/schema' },
        Share: { $ref: './other.yaml#/100%25' },
      })

      const { components } = await loadOpenAPIDocument(source, { rootDir: directory })

      expect(components!.schemas!.Count).toEqual({
        $ref: '#/components/schemas/application~1json-schema',
      })
      expect(components!.schemas!['application/json-schema']).toEqual({ type: 'integer' })
      expect(components!.schemas!.Share).toEqual({ $ref: '#/components/schemas/100%25' })
      expect(components!.schemas!['100%']).toEqual({ type: 'number' })
    })

    it('keeps two refs of one file apart when a hoisted name matches the other ref', async () => {
      const directory = createDirectory({
        'common.yaml': [
          "Legacy: { properties: { bar: { $ref: '#/legacy/Bar' } } }",
          "Current: { properties: { bar: { $ref: '#/components/schemas/Bar' } } }",
          'legacy: { Bar: { type: string } }',
          'components: { schemas: { Bar: { type: integer } } }',
        ].join('\n'),
      })
      const source = createDocument({
        Legacy: { $ref: './common.yaml#/Legacy' },
        Current: { $ref: './common.yaml#/Current' },
      })

      const { components } = await loadOpenAPIDocument(source, { rootDir: directory })

      expect((components!.schemas!.Current as any).properties.bar).toEqual({
        $ref: '#/components/schemas/schemas-Bar',
      })
      expect(components!.schemas!['schemas-Bar']).toEqual({ type: 'integer' })
    })

    it('bundles a document whose refs chain through 5,000 schemas', async () => {
      const schemas = Object.fromEntries(
        Array.from({ length: 5000 }, (_, index) => [
          `Node${index}`,
          {
            type: 'object',
            properties: {
              next: {
                type: 'array',
                items: { $ref: `#/components/schemas/Node${(index + 1) % 5000}` },
              },
            },
          },
        ]),
      )

      await expect(loadOpenAPIDocument(createDocument(schemas))).resolves.toBeDefined()
    })

    it('bundles the external refs inside an extension that a local $ref points into', async () => {
      const document = await loadOpenAPIDocument(
        {
          ...createDocument({ Tag: { $ref: '#/x-shared/Tag' } }),
          'x-shared': { Tag: { properties: { pet: { $ref: './multi-file/schemas/tag.yaml' } } } },
        },
        { rootDir: fixturesDir },
      )

      expect((document['x-shared'] as any).Tag.properties.pet).toEqual({
        $ref: '#/components/schemas/tag',
      })
    })
  })

  describe('onFileRead', () => {
    it('receives the root file and every file its refs point into', async () => {
      const filePaths: string[] = []

      await loadOpenAPIDocument(multiFileRoot, {
        onFileRead: (filePath) => filePaths.push(filePath),
      })

      expect(filePaths.map((filePath) => path.relative(fixturesDir, filePath)).sort()).toEqual([
        'multi-file/code-samples/get-pet.sh',
        'multi-file/legacy/errors.yaml',
        'multi-file/legacy/pet.yaml',
        'multi-file/legacy/responses.yaml',
        'multi-file/parameters.yaml',
        'multi-file/responses.yaml',
        'multi-file/root.yaml',
        'multi-file/schemas/animal.yaml',
        'multi-file/schemas/cat.yaml',
        'multi-file/schemas/dog.yaml',
        'multi-file/schemas/errors.yaml',
        'multi-file/schemas/owner.json',
        'multi-file/schemas/pet.yaml',
        'multi-file/schemas/tag.yaml',
      ])
    })

    it('receives a referenced file that fails to read', async () => {
      const filePaths: string[] = []

      await expect(
        loadOpenAPIDocument(createDocument({ Pet: { $ref: './missing.yaml' } }), {
          rootDir: fixturesDir,
          onFileRead: (filePath) => filePaths.push(filePath),
        }),
      ).rejects.toThrow('missing.yaml')
      expect(filePaths).toEqual([path.join(fixturesDir, 'missing.yaml')])
    })
  })

  describe('errors', () => {
    it('rejects a Swagger 2.0 document', async () => {
      await expect(
        loadOpenAPIDocument({
          swagger: '2.0',
          info: { title: 'Legacy API', version: '1.0.0' },
        }),
      ).rejects.toThrow('Swagger 2.0')
    })

    it('rejects a document declaring openapi 2.0.0', async () => {
      await expect(
        loadOpenAPIDocument({
          openapi: '2.0.0',
          info: { title: 'Legacy API', version: '1.0.0' },
        }),
      ).rejects.toThrow('unsupported OpenAPI version `2.0.0`')
    })

    it('names a $ref whose file is missing', async () => {
      await expect(
        loadOpenAPIDocument(
          createDocument({
            Pet: { $ref: './missing.yaml' },
          }),
          { rootDir: fixturesDir },
        ),
      ).rejects.toThrow('Failed to resolve `$ref` `./missing.yaml`')
    })

    it('names the file it fails to read', async () => {
      await expect(loadOpenAPIDocument('missing.yaml', { rootDir: fixturesDir })).rejects.toThrow(
        path.join(fixturesDir, 'missing.yaml'),
      )
    })

    it('names the URL it fails to fetch', async () => {
      await expect(loadOpenAPIDocument(`${baseURL}/missing.yaml`)).rejects.toThrow(
        `${baseURL}/missing.yaml`,
      )
    })

    it('names the URL whose fetch times out', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation((_input, init) =>
          init?.signal
            ? Promise.reject(
                new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
              )
            : Promise.reject(new Error('Fetched without a timeout')),
        )

      try {
        await expect(loadOpenAPIDocument(`${baseURL}/slow.yaml`)).rejects.toThrow(
          `Timed out fetching \`${baseURL}/slow.yaml\` after 30 seconds`,
        )
      } finally {
        fetchSpy.mockRestore()
      }
    })

    it('names the URL whose body times out after the headers arrive', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(
                new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
              )
            },
          }),
        ),
      )

      try {
        await expect(loadOpenAPIDocument(`${baseURL}/slow.yaml`)).rejects.toThrow(
          `Timed out fetching \`${baseURL}/slow.yaml\` after 30 seconds`,
        )
      } finally {
        fetchSpy.mockRestore()
      }
    })

    it('names the status of an error response whose body fails', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('terminated'))
            },
          }),
          { status: 404, statusText: 'Not Found' },
        ),
      )

      try {
        await expect(loadOpenAPIDocument(`${baseURL}/missing.yaml`)).rejects.toThrow(
          `Failed to fetch \`${baseURL}/missing.yaml\` – 404 Not Found`,
        )
      } finally {
        fetchSpy.mockRestore()
      }
    })

    it('names a $ref holding a malformed percent escape', async () => {
      const source = createDocument({
        Tag: { $ref: './multi-file/schemas/tag.yaml' },
        Share: { $ref: '#/components/schemas/100%' },
      })

      await expect(loadOpenAPIDocument(source, { rootDir: fixturesDir })).rejects.toThrow(
        'Failed to resolve `$ref` `#/components/schemas/100%`',
      )
    })

    it('names the file it fails to parse', async () => {
      const filePath = path.join(
        createDirectory({ 'invalid.yaml': 'openapi: [3.1.0\n' }),
        'invalid.yaml',
      )

      await expect(loadOpenAPIDocument(filePath)).rejects.toThrow(filePath)
    })
  })
})

function createDocument(schemas: Record<string, unknown>) {
  return {
    openapi: '3.1.0',
    info: { title: 'Bundled API', version: '1.0.0' },
    paths: {},
    components: { schemas },
  }
}
