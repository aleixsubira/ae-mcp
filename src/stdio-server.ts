/**
 * AE-MCP Stdio Server
 *
 * MCP server implementation using stdio transport.
 * Handles all tool definitions and communication with After Effects.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema
} from '@modelcontextprotocol/sdk/types.js';

import { FileCommunicator } from './ae-integration/file-communicator.js';
import * as generators from './ae-integration/scriptGenerator.js';
import { createErrorResponse } from './ae-integration/errorHandler.js';
import { Logger } from './types/mcpTypes.js';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DEFAULT_PROBE_DIR, isProbeDir, pruneProbeDir, measureAeDiskCache } from './ae-integration/probeDir.js';

// Create logger
const logger: Logger = {
  debug: (msg, meta) => console.error(`[DEBUG] ${msg}`, meta ? JSON.stringify(meta) : ''),
  info: (msg, meta) => console.error(`[INFO] ${msg}`, meta ? JSON.stringify(meta) : ''),
  warn: (msg, meta) => console.error(`[WARN] ${msg}`, meta ? JSON.stringify(meta) : ''),
  error: (msg, meta) => console.error(`[ERROR] ${msg}`, meta ? JSON.stringify(meta) : '')
};

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  generator: (params: any) => string;
  /** Milliseconds to wait for After Effects; the communicator default (60 s) otherwise. */
  timeoutMs?: number;
}

// Tools that write a render to disk: the free space on the output volume is
// checked before anything is sent to After Effects (02/12/2026).
const DISK_CHECKED_TOOLS: Record<string, string> = {
  render_audio: DEFAULT_PROBE_DIR,
  render_preview: DEFAULT_PROBE_DIR,
  render_frame: DEFAULT_PROBE_DIR,
  render_frames: '~/Desktop'
};

/** Below this many GB free on the output volume, renders are refused. AE_MCP_MIN_FREE_GB overrides it. */
const DEFAULT_MIN_FREE_GB = 10;

// Tool definitions
const TOOLS: ToolDef[] = [
  // ============================================
  // PROJECT TOOLS
  // ============================================
  {
    name: 'create_project',
    description: 'Create a new After Effects project',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Optional project name' }
      }
    },
    generator: generators.generateCreateProject
  },
  {
    name: 'open_project',
    description: 'Open an existing After Effects project',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the project file' }
      },
      required: ['path']
    },
    generator: generators.generateOpenProject
  },
  {
    name: 'save_project',
    description: 'Save the current project IN PLACE, overwriting it. For routine checkpoints prefer increment_and_save, which cannot destroy the previous state.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional path to save as' }
      }
    },
    generator: generators.generateSaveProject
  },
  {
    name: 'increment_and_save',
    description: 'Save the project under the next free numbered filename, leaving the ' +
      'current file untouched (…Test 5.aep -> …Test 6.aep). Prefer this over save_project ' +
      'for routine checkpoints: it can never overwrite the last known-good state.',
    inputSchema: { type: 'object', properties: {} },
    generator: generators.generateIncrementAndSave
  },
  {
    name: 'reopen_project',
    description: 'Open again, from disk, the .aep that is open now. Never saves: if there are unsaved changes it does nothing and says so (save with increment_and_save first, then call it on the new file). Refuses while the render queue is rendering. Missing-footage dialogs are suppressed. The AE-MCP panel stays connected. Use it after adding, deleting, moving or re-sourcing sound layers by script, which After Effects 2027 leaves out of the audio render until the project is reloaded.',
    inputSchema: { type: 'object', properties: {} },
    generator: generators.generateReopenProject,
    timeoutMs: 10 * 60 * 1000
  },
  {
    name: 'render_audio',
    description: 'Render the audio of a composition to an AIFF file (48 kHz, 24 bit when After Effects takes it; the result says what it kept) through the AE render queue, without disturbing the user\'s queue: if the queue is rendering it does nothing and says so; otherwise it unmarks the user\'s marked items, adds and renders only its own item, removes it and marks the user\'s items again as they were. Never writes over an existing file (a taken name gets _2, _3). Refuses when the output volume is low on space. Returns the path, the duration and how long it took. Note: sound layers added, deleted, moved or re-sourced by script may not be heard until reopen_project.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        start: { type: 'number', description: 'From (seconds from the comp start). With end; without both, the work area' },
        end: { type: 'number', description: 'To (seconds from the comp start)' },
        outputDir: { type: 'string', description: 'Output folder (default ~/Desktop/ae-mcp-pruebas, where files older than 7 days are deleted before each render)' },
        fileName: { type: 'string', description: 'File name without extension (default <comp>_audio_<date-time>)' }
      }
    },
    generator: generators.generateRenderAudio,
    timeoutMs: 15 * 60 * 1000
  },
  {
    name: 'render_preview',
    description: 'Render a short stretch of a composition to an H.264 MP4 with audio, at the comp size, through the AE render queue (not Media Encoder, which loses Trapcode Form), so Claude can watch and show movement. Same queue rules as render_audio: does nothing while the queue is rendering, leaves the user\'s queue as it was, never writes over a file, refuses when the output volume is low on space. resolution half/third/quarter renders faster and smaller. Returns the path, the size, the duration and how long it took.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        start: { type: 'number', description: 'From (seconds from the comp start)' },
        end: { type: 'number', description: 'To (seconds from the comp start)' },
        outputDir: { type: 'string', description: 'Output folder (default ~/Desktop/ae-mcp-pruebas, where files older than 7 days are deleted before each render)' },
        fileName: { type: 'string', description: 'File name without extension (default <comp>_preview_<date-time>)' },
        resolution: { type: 'string', enum: ['full', 'half', 'third', 'quarter'], description: 'Render resolution (default full)' }
      },
      required: ['start', 'end']
    },
    generator: generators.generateRenderPreview,
    timeoutMs: 30 * 60 * 1000
  },
  {
    name: 'purge_cache',
    description: 'Empty After Effects\' memory caches and, unless disk is false, its disk cache (Purge > All Memory & Disk Cache), to get disk space back. Does nothing while the render queue is rendering. Never touches the project or its files. Returns the disk cache size before and after and the free space. Renders refuse below 10 GB free: this is the first thing to try then.',
    inputSchema: {
      type: 'object',
      properties: {
        disk: { type: 'boolean', description: 'Also empty the disk cache (default true)' }
      }
    },
    generator: generators.generatePurgeCache,
    timeoutMs: 10 * 60 * 1000
  },
  {
    name: 'sample_properties',
    description: 'Read values from After Effects frame by frame and write them to a JSON file, in one call: any property (transform, camera zoom, effect parameters such as Trapcode Form, mask and shape paths, time remap) with valueAtTime(t, false), the value after its expression; layer attributes (active per frame, inPoint, outPoint, startTime, stretch, enabled); or the value an expression returns, such as thisComp.layer("ESPANA").toComp([0,0,0]), which ExtendScript cannot compute: that runs on a temporary layer that is removed at the end, and only then is the project marked as changed (projectChanged). Read-only otherwise. Times are frames of the main comp from 0; an entry in another comp is read at t + timeOffset, which the caller works out. Never writes over a file. Does nothing while AE renders. Returns the path and the first and last value of each entry; the values are in the file.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Main composition ID (its frames are the time base)' },
        compName: { type: 'string', description: 'Main composition name' },
        properties: {
          type: 'array',
          description: 'What to read. Each entry has ONE of path, attribute or expression.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Name of the series in the file (default from layer and path)' },
              comp: { type: 'string', description: 'Comp of this entry, when it is not the main one' },
              layer: { type: ['string', 'number'], description: 'Layer name or index (with path or attribute)' },
              path: { type: ['array', 'string'], items: { type: 'string' }, description: 'Names or match names from the layer down, e.g. ["Position"], ["Zoom"], ["Land", "tc Form-0013"], ["ADBE Mask Parade", "Mask 1", "ADBE Mask Shape"]. Transform, Camera Options, Effects, Masks and Contents can be left out of the start. A string splits on ">".' },
              attribute: { type: 'string', enum: ['active', 'enabled', 'inPoint', 'outPoint', 'startTime', 'stretch'], description: 'A layer attribute instead of a property; active is read per frame, the others once' },
              expression: { type: 'string', description: 'An expression whose value is read, evaluated in the entry comp' },
              dimensions: { type: 'number', enum: [1, 2, 3], description: 'Values the expression returns (default 3; a 2D result reads with a 0 third value)' },
              timeOffset: { type: 'number', description: 'Seconds added to the main comp time for this entry (default 0)' }
            }
          }
        },
        fromFrame: { type: 'number', description: 'First frame of the main comp, from 0. With toFrame; without a span, the work area' },
        toFrame: { type: 'number', description: 'Last frame, included' },
        start: { type: 'number', description: 'Or the span in seconds: from' },
        end: { type: 'number', description: 'Or the span in seconds: to' },
        step: { type: 'number', description: 'Every how many frames (default 1)' },
        decimals: { type: 'number', description: 'Rounding (default 4)' },
        outputDir: { type: 'string', description: 'Folder of the JSON (default ~/Desktop/ae-mcp-pruebas; JSON files there are not cleaned)' },
        fileName: { type: 'string', description: 'File name without extension (default <comp>_samples_<date-time>)' }
      },
      required: ['properties']
    },
    generator: generators.generateSampleProperties,
    timeoutMs: 15 * 60 * 1000
  },
  {
    name: 'close_project',
    description: 'Close the current project',
    inputSchema: {
      type: 'object',
      properties: {
        save: { type: 'boolean', description: 'Save before closing' }
      }
    },
    generator: generators.generateCloseProject
  },
  {
    name: 'get_project_info',
    description: 'Get information about the current project',
    inputSchema: {
      type: 'object',
      properties: {}
    },
    generator: generators.generateGetProjectInfo
  },
  {
    name: 'import_footage',
    description: 'Import footage file into the project',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the file to import' },
        name: { type: 'string', description: 'Optional name for the imported item' },
        sequence: { type: 'boolean', description: 'Import as image sequence' },
        forceAlphabetical: { type: 'boolean', description: 'Force alphabetical order for sequences' }
      },
      required: ['path']
    },
    generator: generators.generateImportFootage
  },

  // ============================================
  // COMPOSITION TOOLS
  // ============================================
  {
    name: 'create_composition',
    description: 'Create a new composition',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Composition name' },
        width: { type: 'number', description: 'Width in pixels' },
        height: { type: 'number', description: 'Height in pixels' },
        frameRate: { type: 'number', description: 'Frame rate' },
        duration: { type: 'number', description: 'Duration in seconds' },
        backgroundColor: {
          type: 'object',
          properties: {
            r: { type: 'number' },
            g: { type: 'number' },
            b: { type: 'number' }
          },
          description: 'Background color (0-1 range)'
        }
      },
      required: ['name', 'width', 'height', 'frameRate', 'duration']
    },
    generator: generators.generateCreateComposition
  },
  {
    name: 'modify_composition',
    description: 'Modify an existing composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name (alternative to ID)' },
        name: { type: 'string', description: 'New name' },
        width: { type: 'number', description: 'New width' },
        height: { type: 'number', description: 'New height' },
        frameRate: { type: 'number', description: 'New frame rate' },
        duration: { type: 'number', description: 'New duration' },
        backgroundColor: { type: 'object', description: 'New background color' }
      }
    },
    generator: generators.generateModifyComposition
  },
  {
    name: 'duplicate_composition',
    description: 'Duplicate a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        newName: { type: 'string', description: 'Name for the duplicate' }
      }
    },
    generator: generators.generateDuplicateComposition
  },
  {
    name: 'delete_composition',
    description: 'Delete a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' }
      }
    },
    generator: generators.generateDeleteComposition
  },
  {
    name: 'list_compositions',
    description: 'List all compositions in the project',
    inputSchema: {
      type: 'object',
      properties: {}
    },
    generator: generators.generateListCompositions
  },
  {
    name: 'get_composition_info',
    description: 'Get detailed information about a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' }
      }
    },
    generator: generators.generateGetCompositionInfo
  },
  {
    name: 'render_frame',
    description: 'Render a single frame of a composition to a PNG file on disk. Returns the file path so the AI can inspect what the comp actually looks like.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        time: { type: 'number', description: 'Time in seconds of the frame to render' },
        outputDir: { type: 'string', description: 'Output folder (default ~/Desktop/ae-mcp-pruebas, where files older than 7 days are deleted before each render)' },
        fileName: { type: 'string', description: 'Output file name (default: <comp>_t<time>s.png)' }
      },
      required: ['time']
    },
    generator: generators.generateRenderFrame
  },
  {
    name: 'get_comp_report',
    description: 'Full composition report: every layer with geometry, text data, fonts (used vs installed), expressions, keyframes, and animated values sampled over time (at markers by default). Use it to verify the real state of a comp.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        sampleTimes: { type: 'array', items: { type: 'number' }, description: 'Times in seconds to sample animated values (default: comp markers, else 5 uniform points)' },
        textPreview: { type: 'number', description: 'Max characters of text per layer (default 120)' }
      }
    },
    generator: generators.generateGetCompReport
  },
  {
    name: 'dump_all_comps',
    description: 'Dump EVERY composition in the project to one JSON file each, in a single call. dump_comp_report is one comp per call, and a project with 159 comps then never gets fully refreshed: parts of the dump go stale and nothing says so. Writes <outDir>/<comp name>.json (slashes become dashes) and keeps going if one comp fails, returning the list of failures.',
    inputSchema: {
      type: 'object',
      properties: {
        outDir: { type: 'string', description: 'Absolute path of the folder to write into. Created if missing.' },
        sampleTimes: { type: 'array', items: { type: 'number' }, description: 'Times in seconds to sample animated values' },
        textPreview: { type: 'number', description: 'Max characters of text per layer (default 120)' },
        soloNombre: { type: 'string', description: 'Only comps whose name contains this. For trying it on a few before the whole project.' }
      },
      required: ['outDir']
    },
    generator: generators.generateDumpAllComps
  },
  {
    name: 'dump_comp_report',
    description: 'Same full report as get_comp_report, but WRITTEN TO A FILE instead of returned. Use it to document many comps: the report is tens of thousands of characters and returning it through the MCP channel does not scale. Returns only the path and the byte count.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        outPath: { type: 'string', description: 'Absolute path of the .json to write. Its folder is created if missing.' },
        sampleTimes: { type: 'array', items: { type: 'number' }, description: 'Times in seconds to sample animated values' },
        textPreview: { type: 'number', description: 'Max characters of text per layer (default 120)' }
      },
      required: ['outPath']
    },
    generator: generators.generateDumpCompReport
  },

  // ============================================
  // LAYER TOOLS
  // ============================================
  {
    name: 'add_solid_layer',
    description: 'Add a solid color layer to a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        name: { type: 'string', description: 'Layer name' },
        color: {
          type: 'object',
          properties: { r: { type: 'number' }, g: { type: 'number' }, b: { type: 'number' } },
          description: 'Color (0-1 range)'
        },
        width: { type: 'number', description: 'Width (defaults to comp width)' },
        height: { type: 'number', description: 'Height (defaults to comp height)' },
        duration: { type: 'number', description: 'Duration in seconds' },
        startTime: { type: 'number', description: 'Start time in seconds' }
      },
      required: ['name', 'color']
    },
    generator: generators.generateAddSolidLayer
  },
  {
    name: 'add_text_layer',
    description: 'Add a text layer to a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number', description: 'Composition ID' },
        compName: { type: 'string', description: 'Composition name' },
        text: { type: 'string', description: 'Text content' },
        name: { type: 'string', description: 'Layer name' },
        position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
        fontSize: { type: 'number', description: 'Font size in pixels' },
        fontFamily: { type: 'string', description: 'Font family name' },
        color: { type: 'object', description: 'Text color (0-1 range)' },
        justification: { type: 'string', enum: ['LEFT', 'CENTER', 'RIGHT'] }
      },
      required: ['text']
    },
    generator: generators.generateAddTextLayer
  },
  {
    name: 'add_text_layer_advanced',
    description: 'Add a text layer with advanced styling options',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        text: { type: 'string', description: 'Text content' },
        name: { type: 'string' },
        position: { type: 'object' },
        fontSize: { type: 'number' },
        fontFamily: { type: 'string' },
        color: { type: 'object' },
        justification: { type: 'string' },
        tracking: { type: 'number', description: 'Letter spacing' },
        leading: { type: 'number', description: 'Line height' },
        baselineShift: { type: 'number' },
        strokeColor: { type: 'object' },
        strokeWidth: { type: 'number' },
        strokeOverFill: { type: 'boolean' }
      },
      required: ['text']
    },
    generator: generators.generateAddTextLayerAdvanced
  },
  {
    name: 'add_shape_layer',
    description: 'Add a shape layer to a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        name: { type: 'string', description: 'Layer name' },
        shape: { type: 'string', enum: ['rectangle', 'ellipse', 'polygon', 'star'], description: 'Shape type' },
        size: { type: 'object', properties: { width: { type: 'number' }, height: { type: 'number' } } },
        position: { type: 'object' },
        fillColor: { type: 'object', description: 'Fill color (0-1 range)' },
        strokeColor: { type: 'object', description: 'Stroke color (0-1 range)' },
        strokeWidth: { type: 'number' },
        points: { type: 'number', description: 'Number of points for polygon/star' },
        innerRadius: { type: 'number', description: 'Inner radius for star' },
        outerRadius: { type: 'number', description: 'Outer radius for polygon/star' }
      }
    },
    generator: generators.generateAddShapeLayer
  },
  {
    name: 'add_null_layer',
    description: 'Add a null object layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        name: { type: 'string', description: 'Layer name' }
      }
    },
    generator: generators.generateAddNullLayer
  },
  {
    name: 'add_adjustment_layer',
    description: 'Add an adjustment layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        name: { type: 'string', description: 'Layer name' }
      }
    },
    generator: generators.generateAddAdjustmentLayer
  },
  {
    name: 'add_camera_layer',
    description: 'Add a camera layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        name: { type: 'string' },
        type: { type: 'string', enum: ['ONE_NODE', 'TWO_NODE'] },
        zoom: { type: 'number' }
      }
    },
    generator: generators.generateAddCameraLayer
  },
  {
    name: 'add_light_layer',
    description: 'Add a light layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        name: { type: 'string' },
        type: { type: 'string', enum: ['PARALLEL', 'SPOT', 'POINT', 'AMBIENT'] },
        color: { type: 'object' },
        intensity: { type: 'number' }
      }
    },
    generator: generators.generateAddLightLayer
  },
  {
    name: 'add_av_layer',
    description: 'Add a footage item as a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        itemId: { type: 'number', description: 'Project item ID' },
        itemName: { type: 'string', description: 'Project item name' },
        startTime: { type: 'number' }
      }
    },
    generator: generators.generateAddAVLayer
  },
  {
    name: 'reorder_layer',
    description: 'Move a layer within the stacking order: to the top, to the bottom, or before/after another layer. ' +
      'Index 1 is the TOP of the stack in After Effects, so "top" is front-most and "bottom" is back-most. ' +
      'New layers always enter at the top, so this is what puts a background under the rest.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        to: { type: 'string', enum: ['top', 'bottom', 'before', 'after'], description: 'Where to move it' },
        refLayerIndex: { type: 'number', description: 'Reference layer, for before/after' },
        refLayerName: { type: 'string', description: 'Reference layer, for before/after' }
      },
      required: ['to']
    },
    generator: generators.generateReorderLayer
  },
  {
    name: 'precompose_layers',
    description: 'Precompose selected layers into a new composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndices: { type: 'array', items: { type: 'number' }, description: 'Layer indices to precompose' },
        name: { type: 'string', description: 'Name for the new precomp' },
        moveAttributes: { type: 'boolean', description: 'Move attributes to new comp' }
      },
      required: ['layerIndices', 'name']
    },
    generator: generators.generatePrecomposeLayers
  },
  {
    name: 'modify_layer',
    description: 'Modify layer properties',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        name: { type: 'string' },
        enabled: { type: 'boolean' },
        solo: { type: 'boolean' },
        shy: { type: 'boolean' },
        guideLayer: { type: 'boolean', description: 'Mark as guide layer: visible in the viewer, excluded from the render (Render Settings default is "Guide Layers: All Off").' },
        locked: { type: 'boolean' },
        inPoint: { type: 'number' },
        outPoint: { type: 'number' },
        startTime: { type: 'number' },
        stretch: { type: 'number' },
        blendMode: { type: 'string' },
        parent: { type: 'number' },
        is3D: { type: 'boolean' },
        position: { type: 'object' },
        anchorPoint: { type: 'array', items: { type: 'number' }, description: '[x, y] or [x, y, z]. Moving the anchor also moves any layer parented to this one.' },
        label: { type: 'number', description: 'Layer colour swatch. 0 = none, 1-16 = the After Effects palette. Use it to colour-code by role so a long timeline reads at a glance.' },
        scale: { type: 'array', items: { type: 'number' } },
        rotation: { type: 'number' },
        opacity: { type: 'number' }
      }
    },
    generator: generators.generateModifyLayer
  },
  {
    name: 'replace_layer_source',
    description: 'Point one layer at a different source composition or footage item, keeping its effects, expressions, keyframes, parenting and track matte. Unlike replace_footage, which swaps the file behind an item for every layer using it, this changes a single layer.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        sourceItemId: { type: 'number' },
        sourceItemName: { type: 'string' },
        fixExpressions: { type: 'boolean', description: 'Let After Effects rewrite expression text. Default false: on a template the expressions are the specification and should not be edited behind your back.' }
      }
    },
    generator: generators.generateReplaceLayerSource
  },
  {
    name: 'delete_layer',
    description: 'Delete a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' }
      }
    },
    generator: generators.generateDeleteLayer
  },
  {
    name: 'add_mask',
    description: 'Add an ellipse or rectangle mask to a layer, still or animated, as an ordinary After Effects mask (Mask Path, Mask Feather, Mask Opacity, Mask Expansion) that a person can retouch by hand. Coordinates are layer space (before the layer transform); for a comp-sized layer that is not moved or scaled they equal comp coordinates. keys animate it: each key may set center, size, feather, opacity and expansion at a time; what a key leaves out keeps the previous key value. ease: linear (default), ease (easy ease) or hold. Use it to show a layer only inside a soft moving circle, or to erase part of it.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        name: { type: 'string', description: 'Mask name' },
        shape: { type: 'string', enum: ['ellipse', 'rect'], description: 'Default ellipse' },
        center: { type: 'array', items: { type: 'number' }, description: '[x, y] in layer pixels. Default: layer centre' },
        size: { type: 'array', items: { type: 'number' }, description: '[width, height] in pixels. Default: half the layer' },
        feather: { type: 'number', description: 'Mask feather in pixels (same on x and y)' },
        opacity: { type: 'number', description: 'Mask opacity 0..100' },
        expansion: { type: 'number', description: 'Mask expansion in pixels' },
        mode: { type: 'string', enum: ['add', 'subtract', 'intersect', 'lighten', 'darken', 'difference', 'none'], description: 'Default add' },
        inverted: { type: 'boolean' },
        keys: {
          type: 'array',
          description: 'Keyframes, in comp seconds.',
          items: {
            type: 'object',
            properties: {
              time: { type: 'number' },
              center: { type: 'array', items: { type: 'number' } },
              size: { type: 'array', items: { type: 'number' } },
              feather: { type: 'number' },
              opacity: { type: 'number' },
              expansion: { type: 'number' },
              ease: { type: 'string', enum: ['linear', 'ease', 'hold'] }
            },
            required: ['time']
          }
        }
      }
    },
    generator: generators.generateAddMask
  },
  {
    name: 'set_track_matte',
    description: 'Make one layer the track matte of another (After Effects 23 or newer, Layer.setTrackMatte; the matte can be anywhere in the stack). type alpha, alpha_inverted, luma or luma_inverted; none removes it. The matte layer is switched off (its eye) unless hideMatte is false, as After Effects does by hand.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number', description: 'Layer that gets the matte' },
        layerName: { type: 'string', description: 'Layer that gets the matte' },
        matteLayerIndex: { type: 'number' },
        matteLayerName: { type: 'string' },
        type: { type: 'string', enum: ['alpha', 'alpha_inverted', 'luma', 'luma_inverted', 'none'] },
        hideMatte: { type: 'boolean' }
      }
    },
    generator: generators.generateSetTrackMatte
  },
  {
    name: 'set_keyframes',
    description: 'Set MANY keyframes on one property in ONE call (one Undo step), as ordinary keyframes a person can retouch. set_keyframe is one key per call: a curve copied frame by frame from a reference is dozens of calls. Property: same names as set_keyframe ("opacity", "position", "scale") or a path like "Effects/Exposure/Exposure". keys: { time (comp seconds), value, ease: linear (default) | ease | hold }. replace: true removes the existing keys of that property first.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        keys: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              time: { type: 'number' },
              value: { description: 'Number or array of numbers' },
              ease: { type: 'string', enum: ['linear', 'ease', 'hold'] }
            },
            required: ['time', 'value']
          }
        },
        replace: { type: 'boolean' }
      },
      required: ['property', 'keys']
    },
    generator: generators.generateSetKeyframes
  },
  {
    name: 'add_layers',
    description: 'Add MANY layers to a composition in ONE call (one Undo step): each with its source item, name, start/in/out times, anchor, position, scale, rotation, opacity, blend (normal, add, screen, multiply, overlay), label, enabled, masks (ellipse or rect, layer space, feather, mode, inverted), effects (by match name, with property values) and keyframes (property: opacity, position, scale, rotation or a path like "Effects/Exposure/Exposure"). Does not stop at the first failure: one row per layer. New layers enter on top, in list order (the last one ends on top).',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              itemId: { type: 'number', description: 'Source project item ID' },
              itemName: { type: 'string', description: 'Source project item name' },
              name: { type: 'string' },
              startTime: { type: 'number', description: 'Layer start time in seconds (start is accepted too)' },
              inPoint: { type: 'number' },
              outPoint: { type: 'number' }
            },
            required: ['name']
          }
        }
      },
      required: ['layers']
    },
    generator: generators.generateAddLayers
  },
  {
    name: 'delete_layers',
    description: 'Delete several layers by exact name in ONE call (one Undo step). Every layer with each name is removed; returns how many names were found and which were not.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        names: { type: 'array', items: { type: 'string' } }
      },
      required: ['names']
    },
    generator: generators.generateDeleteLayers
  },
  {
    name: 'list_layers',
    description: 'List all layers in a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' }
      }
    },
    generator: generators.generateListLayers
  },
  {
    name: 'get_layer_info',
    description: 'Get detailed information about a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' }
      }
    },
    generator: generators.generateGetLayerInfo
  },

  // ============================================
  // KEYFRAME TOOLS
  // ============================================
  {
    name: 'set_keyframe',
    description: 'Set a keyframe on a property',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string', description: 'Property name (e.g., "position", "scale", "opacity")' },
        time: { type: 'number', description: 'Time in seconds' },
        value: {
          oneOf: [
            { type: 'number' },
            { type: 'array', items: { type: 'number' } },
            { type: 'string' },
            {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
                z: { type: 'number' }
              },
              required: ['x', 'y']
            }
          ],
          description: 'Property value: number, array of numbers (e.g. [540, 960]), {x,y,z?} object, or string'
        }
      },
      required: ['property', 'time', 'value']
    },
    generator: generators.generateSetKeyframe
  },
  {
    name: 'set_keyframe_advanced',
    description: 'Set a keyframe with easing options',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        time: { type: 'number' },
        value: {
          oneOf: [
            { type: 'number' },
            { type: 'array', items: { type: 'number' } },
            { type: 'string' },
            {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
                z: { type: 'number' }
              },
              required: ['x', 'y']
            }
          ],
          description: 'Property value: number, array of numbers, {x,y,z?} object, or string'
        },
        inType: { type: 'string', enum: ['LINEAR', 'BEZIER', 'HOLD'] },
        outType: { type: 'string', enum: ['LINEAR', 'BEZIER', 'HOLD'] },
        inEase: { type: 'object', properties: { speed: { type: 'number' }, influence: { type: 'number' } } },
        outEase: { type: 'object', properties: { speed: { type: 'number' }, influence: { type: 'number' } } }
      },
      required: ['property', 'time', 'value']
    },
    generator: generators.generateSetKeyframeAdvanced
  },
  {
    name: 'apply_easy_ease',
    description: 'Apply easy ease to keyframes',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        keyframeIndex: { type: 'number', description: 'Specific keyframe (optional, applies to all if omitted)' },
        type: { type: 'string', enum: ['IN', 'OUT', 'BOTH'] }
      },
      required: ['property']
    },
    generator: generators.generateApplyEasyEase
  },
  {
    name: 'set_temporal_ease',
    description: 'Set temporal ease on a keyframe',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        keyframeIndex: { type: 'number' },
        inSpeed: { type: 'number' },
        inInfluence: { type: 'number' },
        outSpeed: { type: 'number' },
        outInfluence: { type: 'number' }
      },
      required: ['property', 'keyframeIndex']
    },
    generator: generators.generateSetTemporalEase
  },
  {
    name: 'offset_keyframes',
    description: 'Offset all keyframes in time',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        offset: { type: 'number', description: 'Time offset in seconds' }
      },
      required: ['property', 'offset']
    },
    generator: generators.generateOffsetKeyframes
  },
  {
    name: 'move_keyframe',
    description: 'Move ONE keyframe to an exact time, keeping its value, interpolation, temporal ease and spatial tangents. Use it when a key has to land on a SPECIFIC frame: offset_keyframes shifts them all and snap_keyframes_to_grid goes to the nearest frame. Refuses on a property with separated dimensions, and reports a clash instead of stacking two keys on the same frame. Dry run by default: pass dryRun false to apply.',
    inputSchema: {
      type: 'object',
      properties: {
        compName: { type: 'string' },
        compId: { type: 'number' },
        layerName: { type: 'string' },
        layerIndex: { type: 'number' },
        property: { type: 'string' },
        keyframeIndex: { type: 'number' },
        time: { type: 'number' },
        dryRun: { type: 'boolean' }
      },
      required: ['property', 'keyframeIndex', 'time']
    },
    generator: generators.generateMoveKeyframe
  },
  {
    name: 'snap_keyframes_to_grid',
    description: 'Round keyframe times to the exact frame grid, preserving value, interpolation type and temporal ease. Defaults to a dry run that only reports what it would move. Refuses to touch a property where two keys would land on the same frame.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        dryRun: { type: 'boolean', description: 'Default true: report only, change nothing. Pass false to actually move the keys.' }
      },
      required: ['property']
    },
    generator: generators.generateSnapKeyframesToGrid
  },
  {
    name: 'scale_keyframe_timing',
    description: 'Scale keyframe timing (speed up or slow down)',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        scale: { type: 'number', description: 'Scale factor (2 = twice as slow, 0.5 = twice as fast)' },
        anchorTime: { type: 'number', description: 'Anchor point for scaling' }
      },
      required: ['property', 'scale']
    },
    generator: generators.generateScaleKeyframeTiming
  },
  {
    name: 'reverse_keyframes',
    description: 'Reverse keyframe order',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' }
      },
      required: ['property']
    },
    generator: generators.generateReverseKeyframes
  },
  {
    name: 'copy_keyframes',
    description: 'Copy keyframes from one property to another',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        sourceLayerIndex: { type: 'number' },
        sourceLayerName: { type: 'string' },
        sourceProperty: { type: 'string' },
        targetLayerIndex: { type: 'number' },
        targetLayerName: { type: 'string' },
        targetProperty: { type: 'string' },
        timeOffset: { type: 'number' }
      },
      required: ['sourceProperty']
    },
    generator: generators.generateCopyKeyframes
  },
  {
    name: 'get_keyframes',
    description: 'Get all keyframes from a property',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' }
      },
      required: ['property']
    },
    generator: generators.generateGetKeyframes
  },
  {
    name: 'get_text_keyframes',
    description: 'Read the CONTENT of every keyframe of a Source Text property, plus whether the text actually changes between them. `get_keyframes` cannot: its keyValue() hands back a whole TextDocument and reading one throws "Text document not of Box document type", because several fields exist only on box text. Without this there is no way to answer "does the copy change over time" except by rendering frames and looking at them.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string', description: 'Defaults to "Source Text".' }
      }
    },
    generator: generators.generateGetTextKeyframes
  },
  {
    name: 'remove_keyframes',
    description: 'Remove keyframes from a property. Say WHICH keys with `times` (seconds) or `indices` (key numbers, 1 = first). Removing every key needs `all: true` on purpose: it used to be the default when no selection was given, so a misspelt parameter name wiped the whole property and still reported success. With `all` it strips every key and leaves the property holding the value it had, so undoing an inherited animation does not also move the layer.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        times: { type: 'array', items: { type: 'number' }, description: 'Times in seconds of the keys to remove. Matches the nearest key within half a frame. A time that matches no key is an error and nothing is removed.' },
        indices: { type: 'array', items: { type: 'number' }, description: 'Key numbers to remove, 1 = the first key. Removed high to low so the numbering does not shift. Out of range is an error.' },
        all: { type: 'boolean', description: 'Remove EVERY key. Required to do so: without `times`, `indices` or this, the call fails instead of wiping the property.' },
        keepValueAt: { type: 'number', description: 'With `all`, the time whose value the property keeps. Defaults to the first key.' }
      },
      required: ['property']
    },
    generator: generators.generateRemoveKeyframes
  },

  // ============================================
  // EXPRESSION TOOLS
  // ============================================
  {
    name: 'set_expression',
    description: 'Set an expression on a property',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        expression: { type: 'string', description: 'JavaScript expression' }
      },
      required: ['property', 'expression']
    },
    generator: generators.generateSetExpression
  },
  {
    name: 'set_expressions',
    description: 'Set the SAME rule on many properties across many compositions in ONE call, and return what each one had before. set_expression is one property per call: repairing a rule that lives in a dozen layers spread over a dozen comps then means a dozen blind calls, with nothing recording the previous state. This returns the previous expression of every property, which is what makes the change reversible, does NOT stop at the first failure (a missing layer is reported in its own row and the rest still apply), and puts everything in a SINGLE undo group, so it is one Undo in After Effects, not a dozen.',
    inputSchema: {
      type: 'object',
      properties: {
        edits: {
          type: 'array',
          description: 'One entry per property to write.',
          items: {
            type: 'object',
            properties: {
              compId: { type: 'number', description: 'Composition ID. Preferred over compName: two comps can share a name.' },
              compName: { type: 'string', description: 'Composition name, when the ID is not at hand.' },
              layerIndex: { type: 'number', description: 'Layer index, 1-based.' },
              layerName: { type: 'string', description: 'Layer name. Takes precedence over layerIndex.' },
              property: { type: 'string', description: 'Property path, same form as set_expression, e.g. "Transform/Position" or "Effects/Contenido · Zoom/Slider".' },
              expression: { type: 'string', description: 'The expression to write.' }
            },
            required: ['property', 'expression']
          }
        }
      },
      required: ['edits']
    },
    generator: generators.generateSetExpressions
  },
  {
    name: 'measure_source_rect',
    description: 'Measure what a layer actually occupies at given times, with full precision, for several layers and times in one call. sourceRectAtTime(t, false), so no effect extension. Needed because a text rig links one block to the one above it by adding sourceRectAtTime(t).height minus a constant, and that constant is the height of that layer at rest: it has to be measured, and the decimals matter. dump_comp_report gives a rect, but rounded and at whatever time the dump sampled, not at the time the expression asks for. Read-only: changes nothing.',
    inputSchema: {
      type: 'object',
      properties: {
        medidas: {
          type: 'array',
          description: 'One entry per layer to measure.',
          items: {
            type: 'object',
            properties: {
              compId: { type: 'number', description: 'Composition ID.' },
              compName: { type: 'string', description: 'Composition name, when the ID is not at hand.' },
              layerIndex: { type: 'number', description: 'Layer index, 1-based.' },
              layerName: { type: 'string', description: 'Layer name. Takes precedence over layerIndex.' },
              times: { type: 'array', items: { type: 'number' }, description: 'Times in seconds.' }
            },
            required: ['times']
          }
        }
      },
      required: ['medidas']
    },
    generator: generators.generateMeasureSourceRect
  },
  {
    name: 'get_expression',
    description: 'Get the expression from a property',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' }
      },
      required: ['property']
    },
    generator: generators.generateGetExpression
  },
  {
    name: 'remove_expression',
    description: 'Remove expression from a property',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' }
      },
      required: ['property']
    },
    generator: generators.generateRemoveExpression
  },
  {
    name: 'enable_expression',
    description: 'Enable or disable an expression',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        enabled: { type: 'boolean' }
      },
      required: ['property', 'enabled']
    },
    generator: generators.generateEnableExpression
  },
  {
    name: 'add_expression_control',
    description: 'Add an expression control effect to a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        controlType: { type: 'string', enum: ['slider', 'color', 'point', 'checkbox', 'dropdown', 'angle', 'layer'] },
        controlName: { type: 'string' },
        defaultValue: {},
        items: {
          type: 'array',
          items: { type: 'string' },
          description: 'Dropdown only: the menu entries. No empty strings, no duplicates, no "|". ' +
            'The control is populated before it is named, because populating a dropdown ' +
            'regenerates the pseudo-effect and drops its name.'
        }
      },
      required: ['controlType', 'controlName']
    },
    generator: generators.generateAddExpressionControl
  },
  {
    name: 'set_dropdown_items',
    description: 'Replace the menu entries of an existing Dropdown Menu Control. ' +
      'The effect name is restored afterwards, so expressions of the form ' +
      'effect("My Dropdown")(1) keep resolving.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effectName: { type: 'string', description: 'Name of the dropdown effect' },
        effectIndex: { type: 'number', description: 'Alternative to effectName' },
        items: {
          type: 'array',
          items: { type: 'string' },
          description: 'Menu entries. No empty strings, no duplicates, no "|".'
        }
      },
      required: ['items']
    },
    generator: generators.generateSetDropdownItems
  },
  {
    name: 'get_dropdown_items',
    description: 'Read the menu entries and current selection of a Dropdown Menu Control. ' +
      'Requires After Effects 26.0 or newer; older versions return readable:false.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effectName: { type: 'string' },
        effectIndex: { type: 'number' }
      },
      required: []
    },
    generator: generators.generateGetDropdownItems
  },
  {
    name: 'apply_expression_template',
    description: 'Apply a pre-built expression template',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' },
        template: {
          type: 'string',
          enum: [
            'wiggle', 'wiggleSmooth', 'wiggleFadeIn', 'wiggleFadeOut',
            'loopCycle', 'loopPingpong', 'loopOffset', 'loopContinue',
            'time', 'clock', 'countdown', 'frameNumber',
            'matchPosition', 'offsetPosition', 'inverseRotation', 'followPath',
            'bounce', 'inertia', 'overshoot', 'springy'
          ]
        },
        params: { type: 'object', description: 'Template parameters' }
      },
      required: ['property', 'template']
    },
    generator: generators.generateApplyExpressionTemplate
  },
  {
    name: 'link_properties',
    description: 'Link two properties with an expression',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        sourceLayerIndex: { type: 'number' },
        sourceLayerName: { type: 'string' },
        sourceProperty: { type: 'string' },
        targetLayerIndex: { type: 'number' },
        targetLayerName: { type: 'string' },
        targetProperty: { type: 'string' },
        offset: { description: 'Offset value (number or array)' }
      },
      required: ['sourceProperty', 'targetProperty']
    },
    generator: generators.generateLinkProperties
  },

  // ============================================
  // EFFECT TOOLS
  // ============================================
  {
    name: 'apply_effect',
    description: 'Apply an effect to a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effect: { type: 'string', description: 'Effect name or match name' },
        properties: { type: 'object', description: 'Effect property values' }
      },
      required: ['effect']
    },
    generator: generators.generateApplyEffect
  },
  {
    name: 'apply_effect_template',
    description: 'Apply a pre-configured effect template',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        template: {
          type: 'string',
          enum: [
            'gaussianBlur', 'directionalBlur', 'glassBlur',
            'curves', 'colorBalance', 'brightnessContrast', 'vibrance',
            'glow', 'dropShadow', 'vignette',
            'cinematicLook', 'vhsRetro', 'neonGlow', 'filmGrain',
            'chromaticAberration', 'duotone'
          ]
        },
        intensity: { type: 'number', description: 'Effect intensity (0-100)' },
        customParams: { type: 'object', description: 'Custom effect parameters' }
      },
      required: ['template']
    },
    generator: generators.generateApplyEffectTemplate
  },
  {
    name: 'modify_effect_properties',
    description: 'Modify parameters of an existing effect, by the parameter names get_effect_params returns. The result lists what was set (modifiedProperties), names that do not exist (notFound) and values AE refused, with the reason and range (failed).',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effectIndex: { type: 'number' },
        effectName: { type: 'string' },
        properties: { type: 'object' }
      },
      required: ['properties']
    },
    generator: generators.generateModifyEffectProperties
  },
  {
    name: 'rename_effect',
    description: 'Rename an effect on a layer. WARNING: expressions reference effects by ' +
      'name, so read the dependent expressions with get_expression first and repair them ' +
      'with set_expression afterwards. A dropdown pseudo-effect breaks silently, with no ' +
      'expression error.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effectName: { type: 'string' },
        effectIndex: { type: 'number' },
        newName: { type: 'string' }
      },
      required: ['newName']
    },
    generator: generators.generateRenameEffect
  },
  {
    name: 'remove_effect',
    description: 'Remove an effect from a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effectIndex: { type: 'number' },
        effectName: { type: 'string' }
      }
    },
    generator: generators.generateRemoveEffect
  },
  {
    name: 'add_to_essential_graphics',
    description: 'Publish one property to a composition\'s Essential Graphics panel, so it becomes a Master Property on every layer that uses this composition. Give the property the same way as set_expression, e.g. "Effects/Contenido · Zoom/Slider". Naming is a separate step: call list_essential_graphics, then rename_essential_graphics_property. Measured 19/08: neither renaming by index in the same call nor addToMotionGraphicsTemplateAs applies a name.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        property: { type: 'string' }
      },
      required: ['property']
    },
    generator: generators.generateAddToEssentialGraphics
  },
  {
    name: 'add_layer_to_essential_graphics',
    description: 'Publish a LAYER as media replacement in a composition\'s Essential Graphics panel: the slot where whoever fills in the content drops their own image or video. Note: a Master Property cannot be republished upward, so publish from a layer that lives in the composition the client actually opens.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' }
      }
    },
    generator: generators.generateAddLayerToEssentialGraphics
  },
  {
    name: 'inspect_api',
    description: 'Ask After Effects, through ExtendScript reflection, which methods and properties an object really exposes. Use it to settle whether an API exists instead of guessing. target: app | project | comp | layer. filter narrows the names by substring.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        target: { type: 'string', enum: ['app', 'project', 'comp', 'layer', 'property'] },
        property: { type: 'string', description: 'Property path, when target is "property". Same form as set_expression, e.g. "Effects/Cantos · radio (px)/Slider".' },
        filter: { type: 'string' }
      },
      required: ['target']
    },
    generator: generators.generateInspectApi
  },
  {
    name: 'list_essential_graphics',
    description: 'List the controls a composition publishes to Essential Graphics.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' }
      }
    },
    generator: generators.generateListEssentialGraphics
  },
  {
    name: 'rename_essential_graphics_property',
    description: 'Rename one published Essential Graphics control by its 1-based index.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        index: { type: 'number' },
        newName: { type: 'string' }
      },
      required: ['index', 'newName']
    },
    generator: generators.generateRenameEssentialGraphicsProperty
  },
  {
    name: 'get_master_properties',
    description: 'Read the Master Properties of a precomp layer: current value, the source composition\'s value, and whether this instance overrides it.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' }
      }
    },
    generator: generators.generateGetMasterProperties
  },
  {
    name: 'set_master_property',
    description: 'Override one Master Property on a precomp layer. For a media replacement slot ("ADBE Layer Source Alternate") pass the NAME of the project item as value: that property is NO_VALUE, so it is written with setAlternateSource, and neither a number nor an item id works. Returns the name of the substitute actually in place, so the change can be verified without a second call.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        propertyName: { type: 'string' },
        propertyIndex: { type: 'number' },
        value: {}
      },
      required: ['value']
    },
    generator: generators.generateSetMasterProperty
  },
  {
    name: 'reorder_effects',
    description: 'Move one effect to a new position in a layer\'s effect stack. Identify the effect by effectIndex or effectName; newIndex is 1-based and must be within the current number of effects.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effectIndex: { type: 'number' },
        effectName: { type: 'string' },
        newIndex: { type: 'number' }
      },
      required: ['newIndex']
    },
    generator: generators.generateReorderEffects
  },
  {
    name: 'copy_effects',
    description: 'Copy effects from one layer to another',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        sourceLayerIndex: { type: 'number' },
        sourceLayerName: { type: 'string' },
        targetLayerIndex: { type: 'number' },
        targetLayerName: { type: 'string' },
        effectIndices: { type: 'array', items: { type: 'number' } }
      }
    },
    generator: generators.generateCopyEffects
  },
  {
    name: 'list_effects',
    description: 'List all effects on a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' }
      }
    },
    generator: generators.generateListEffects
  },
  {
    name: 'list_installed_effects',
    description: 'List the effects installed in After Effects (app.effects), with display name, match name and category. Use it to find the match name of a third-party plugin (Red Giant Universe, VFX, Trapcode, Magic Bullet...) before apply_effect: their menu names rarely work as they are. filter narrows by substring over the three fields, e.g. "Red Giant", "Universe", "glow".',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Case-insensitive substring over display name, match name and category' },
        limit: { type: 'number', description: 'Max entries returned (default 300)' }
      }
    },
    generator: generators.generateListInstalledEffects
  },
  {
    name: 'get_effect_params',
    description: 'Every parameter of one effect on a layer: name, match name, type, current value, min and max, dropdown, keyframes and expression. Topic groups (plugin twirl headers) come as kind "group", children indented by depth. Read it before modify_effect_properties or before writing expressions on a plugin effect: the names are the ones those tools accept.',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        effectIndex: { type: 'number' },
        effectName: { type: 'string' },
        time: { type: 'number', description: 'Seconds at which values are read (default: the comp current time)' }
      }
    },
    generator: generators.generateGetEffectParams
  },

  // ============================================
  // TEMPLATE TOOLS (Motion Graphics)
  // ============================================
  {
    name: 'create_lower_third',
    description: 'Create a lower third graphic with animated text',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        style: { type: 'string', enum: ['modern', 'corporate', 'news', 'minimal', 'social'] },
        name: { type: 'string', description: 'Person/entity name' },
        title: { type: 'string', description: 'Title/role' },
        subtitle: { type: 'string', description: 'Optional subtitle' },
        duration: { type: 'number', description: 'Duration in seconds' },
        animateIn: { type: 'boolean' },
        animateOut: { type: 'boolean' },
        primaryColor: { type: 'object' },
        secondaryColor: { type: 'object' },
        textColor: { type: 'object' },
        position: { type: 'string', enum: ['bottomLeft', 'bottomRight', 'bottomCenter'] }
      },
      required: ['style', 'name', 'title']
    },
    generator: generators.generateCreateLowerThird
  },
  {
    name: 'create_title_card',
    description: 'Create a title card with animations',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        style: { type: 'string', enum: ['cinematic', 'documentary', 'social', 'minimal'] },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        duration: { type: 'number' },
        fontFamily: { type: 'string' },
        fontSize: { type: 'number' },
        color: { type: 'object' },
        backgroundColor: { type: 'object' }
      },
      required: ['style', 'title']
    },
    generator: generators.generateCreateTitleCard
  },
  {
    name: 'create_transition',
    description: 'Create a transition effect layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        type: { type: 'string', enum: ['wipe_left', 'wipe_right', 'wipe_up', 'wipe_down', 'dissolve', 'push', 'slide', 'zoom'] },
        duration: { type: 'number' },
        easing: { type: 'string', enum: ['linear', 'easeIn', 'easeOut', 'easeInOut'] },
        color: { type: 'object' }
      },
      required: ['type']
    },
    generator: generators.generateCreateTransition
  },
  {
    name: 'create_logo_reveal',
    description: 'Create an animated logo reveal',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        logoItemId: { type: 'number', description: 'Project item ID of logo' },
        logoItemName: { type: 'string', description: 'Project item name of logo' },
        style: { type: 'string', enum: ['fade', 'scale', 'slide', 'spin', 'glitch', 'particle'] },
        duration: { type: 'number' },
        backgroundColor: { type: 'object' }
      }
    },
    generator: generators.generateCreateLogoReveal
  },
  {
    name: 'create_text_animator',
    description: 'Add a text animator to a text layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        animatorType: { type: 'string', enum: ['typewriter', 'fadeInChars', 'scaleInChars', 'slideInChars', 'randomize', 'wave'] },
        duration: { type: 'number' },
        delay: { type: 'number', description: 'Delay between characters' }
      },
      required: ['animatorType']
    },
    generator: generators.generateCreateTextAnimator
  },

  // ============================================
  // ASSET TOOLS
  // ============================================
  {
    name: 'import_folder',
    description: 'Import all files from a folder',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder path' },
        recursive: { type: 'boolean', description: 'Include subfolders' }
      },
      required: ['path']
    },
    generator: generators.generateImportFolder
  },
  {
    name: 'replace_footage',
    description: 'Replace footage item with a new file',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'number' },
        itemName: { type: 'string' },
        newPath: { type: 'string', description: 'Path to new footage file' }
      },
      required: ['newPath']
    },
    generator: generators.generateReplaceFootage
  },
  {
    name: 'list_project_folders',
    description: 'List the project folder tree: id, name, full path and item count. Only folders, so a large project stays readable. Use it before move_project_item.',
    inputSchema: { type: 'object', properties: {} },
    generator: generators.generateListProjectFolders
  },
  {
    name: 'audit_project',
    description: 'Audit the project against one root folder before anyone deletes anything. Walks every composition\'s layers, follows precomps, and returns three lists: items in use and already inside the root folder, items IN USE but living outside it (these must be moved in, never deleted), and items nothing references (the only safe candidates to delete). Reports the full folder path of each item, which no other tool exposes. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        rootFolder: { type: 'string', description: 'Folder that should contain the work. Default "0_FAILFAST".' },
        rootComps: { type: 'array', items: { type: 'string' }, description: 'Compositions to treat as the roots of the dependency walk. Omit to use every composition inside rootFolder.' }
      }
    },
    generator: generators.generateAuditProject
  },
  {
    name: 'move_project_item',
    description: 'Move ONE project item (comp, footage, folder) into a folder. This is the surgical alternative to organize_project_items, which invents Compositions/Footage/Solids folders and dumps every root-level item into them.',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'number' },
        itemName: { type: 'string' },
        folderId: { type: 'number' },
        folderName: { type: 'string' },
        createFolder: { type: 'boolean', description: 'Create the destination folder if it does not exist' },
        toRoot: { type: 'boolean', description: 'Move the item to the project root instead of into a folder. The root is not reachable by name or id, so this is the only way out of a folder.' }
      }
    },
    generator: generators.generateMoveProjectItem
  },
  {
    name: 'rename_project_item',
    description: 'Rename ONE project item: a folder, a composition or a footage item. Refuses if the new name is already taken inside the same folder, and reports how many layers use the item, because renaming a comp breaks any expression that names it as text.',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'number' },
        itemName: { type: 'string' },
        newName: { type: 'string', description: 'The new name' }
      },
      required: ['newName']
    },
    generator: generators.generateRenameProjectItem
  },
  {
    name: 'delete_empty_folder',
    description: 'Delete a project folder ONLY if it is empty. A folder with something inside takes its contents with it when removed, so this refuses and lists what is in it instead.',
    inputSchema: {
      type: 'object',
      properties: {
        folderId: { type: 'number' },
        folderName: { type: 'string' }
      }
    },
    generator: generators.generateDeleteEmptyFolder
  },
  {
    name: 'organize_project_items',
    description: 'Organize project items into folders',
    inputSchema: {
      type: 'object',
      properties: {
        structure: { type: 'string', enum: ['type', 'usage', 'custom'] },
        customFolders: { type: 'array', items: { type: 'string' } }
      }
    },
    generator: generators.generateOrganizeProjectItems
  },
  {
    name: 'find_missing_footage',
    description: 'Find all missing footage items in the project',
    inputSchema: {
      type: 'object',
      properties: {}
    },
    generator: generators.generateFindMissingFootage
  },
  {
    name: 'collect_files',
    description: 'Collect project files to a folder',
    inputSchema: {
      type: 'object',
      properties: {
        outputPath: { type: 'string', description: 'Output folder path' },
        includeFootage: { type: 'boolean' },
        includeFonts: { type: 'boolean' }
      },
      required: ['outputPath']
    },
    generator: generators.generateCollectFiles
  },
  {
    name: 'reduce_project',
    description: 'Remove unused items from project',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' }
      }
    },
    generator: generators.generateReduceProject
  },

  // ============================================
  // MARKER TOOLS
  // ============================================
  {
    name: 'add_composition_marker',
    description: 'Add a marker to a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        time: { type: 'number', description: 'Time in seconds' },
        comment: { type: 'string' },
        duration: { type: 'number' },
        chapter: { type: 'string' },
        url: { type: 'string' },
        frameTarget: { type: 'string' },
        cuePointName: { type: 'string' }
      },
      required: ['time']
    },
    generator: generators.generateAddCompositionMarker
  },
  {
    name: 'add_layer_marker',
    description: 'Add a marker to a layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        time: { type: 'number' },
        comment: { type: 'string' },
        duration: { type: 'number' }
      },
      required: ['time']
    },
    generator: generators.generateAddLayerMarker
  },
  {
    name: 'get_markers',
    description: 'Get all markers from a composition or layer',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' }
      }
    },
    generator: generators.generateGetMarkers
  },
  {
    name: 'delete_marker',
    description: 'Delete a marker',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        layerIndex: { type: 'number' },
        layerName: { type: 'string' },
        markerIndex: { type: 'number' }
      },
      required: ['markerIndex']
    },
    generator: generators.generateDeleteMarker
  },
  {
    name: 'set_work_area',
    description: 'Set the work area of a composition',
    inputSchema: {
      type: 'object',
      properties: {
        compId: { type: 'number' },
        compName: { type: 'string' },
        start: { type: 'number', description: 'Start time in seconds' },
        duration: { type: 'number', description: 'Duration in seconds' }
      },
      required: ['start', 'duration']
    },
    generator: generators.generateSetWorkArea
  }
];

interface DiskCheck {
  ok: boolean;
  path: string;
  freeGB: number | null;
  minFreeGB: number;
  message: string;
}

/**
 * Free space on the volume that holds `dir` (or its nearest existing parent,
 * since the output folder may not exist yet). When the space cannot be read the
 * render is allowed and the result says so: a broken check must not block work.
 */
function checkFreeSpace(dir: string): DiskCheck {
  const envMin = Number(process.env.AE_MCP_MIN_FREE_GB);
  const minFreeGB = isFinite(envMin) && envMin > 0 ? envMin : DEFAULT_MIN_FREE_GB;
  let p = dir.trim();
  if (p === '~' || p.indexOf('~/') === 0) {
    p = path.join(os.homedir(), p.substring(1));
  }
  p = path.resolve(p);
  while (!fs.existsSync(p) && path.dirname(p) !== p) {
    p = path.dirname(p);
  }
  try {
    const st = fs.statfsSync(p);
    const freeGB = Math.round((st.bavail * st.bsize) / 1e9 * 10) / 10;
    if (freeGB < minFreeGB) {
      return {
        ok: false, path: p, freeGB, minFreeGB,
        message: `Only ${freeGB} GB free on the volume of ${p} (minimum ${minFreeGB} GB). Nothing was rendered: free some space first.`
      };
    }
    return { ok: true, path: p, freeGB, minFreeGB, message: '' };
  } catch (error) {
    return { ok: true, path: p, freeGB: null, minFreeGB, message: `Free space could not be read: ${error}` };
  }
}

// Create tool lookup map
const toolMap = new Map<string, ToolDef>();
TOOLS.forEach(tool => toolMap.set(tool.name, tool));

// Create communicator
const communicator = new FileCommunicator({ logger });

// Create MCP server
const server = new Server(
  {
    name: 'ae-mcp',
    version: '1.0.0'
  },
  {
    capabilities: {
      tools: {},
      resources: {},
      prompts: {}
    }
  }
);

// List tools handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: TOOLS.map(tool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema
    }))
  };
});

// Call tool handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  const tool = toolMap.get(name);
  if (!tool) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ success: false, error: `Unknown tool: ${name}` })
        }
      ],
      isError: true
    };
  }

  try {
    // Generate the script
    const script = tool.generator(args as any || {});

    // Renders: refuse before touching After Effects when the disk is nearly full.
    let disk: DiskCheck | null = null;
    if (DISK_CHECKED_TOOLS[name] !== undefined) {
      const outDir = typeof (args as any)?.outputDir === 'string' && (args as any).outputDir.trim()
        ? (args as any).outputDir
        : DISK_CHECKED_TOOLS[name];
      disk = checkFreeSpace(outDir);
      if (!disk.ok) {
        const cache = measureAeDiskCache();
        const cacheGB = cache.reduce((a, c) => a + c.sizeGB, 0);
        if (cacheGB > 0) {
          disk.message += ` After Effects' disk cache holds ${Math.round(cacheGB * 10) / 10} GB: purge_cache empties it.`;
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: disk.message, disk }) }],
          isError: true
        };
      }
    }

    // Test renders in the default folder: drop the ones older than a week first.
    let probe: ReturnType<typeof pruneProbeDir> | null = null;
    if (DISK_CHECKED_TOOLS[name] !== undefined && name !== 'render_frames' && isProbeDir((args as any)?.outputDir)) {
      probe = pruneProbeDir();
    }

    const cacheBefore = name === 'purge_cache' ? measureAeDiskCache() : null;

    // Execute in After Effects
    const result = await communicator.executeScript(script, tool.timeoutMs);
    if (disk && result && typeof result === 'object') {
      (result as any).disk = { freeGB: disk.freeGB, minFreeGB: disk.minFreeGB, volumeOf: disk.path };
    }
    if (probe && result && typeof result === 'object') {
      (result as any).probeFolder = probe;
    }
    if (cacheBefore && result && typeof result === 'object') {
      const after = checkFreeSpace(os.homedir());
      (result as any).aeDiskCache = { before: cacheBefore, after: measureAeDiskCache(), freeGBNow: after.freeGB };
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result)
        }
      ],
      isError: !result.success
    };
  } catch (error) {
    const errorResponse = createErrorResponse(error instanceof Error ? error : String(error));
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(errorResponse)
        }
      ],
      isError: true
    };
  }
});

// List resources handler
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: 'ae://project/current',
        name: 'Current Project',
        description: 'Information about the current After Effects project',
        mimeType: 'application/json'
      },
      {
        uri: 'ae://compositions',
        name: 'Compositions',
        description: 'List of all compositions in the project',
        mimeType: 'application/json'
      }
    ]
  };
});

// Read resource handler
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;

  try {
    let script: string;

    if (uri === 'ae://project/current') {
      script = generators.generateGetProjectInfo();
    } else if (uri === 'ae://compositions') {
      script = generators.generateListCompositions();
    } else {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ error: 'Unknown resource' })
          }
        ]
      };
    }

    const result = await communicator.executeScript(script);

    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(result.data || result)
        }
      ]
    };
  } catch (error) {
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ error: String(error) })
        }
      ]
    };
  }
});

// List prompts handler
server.setRequestHandler(ListPromptsRequestSchema, async () => {
  return {
    prompts: [
      {
        name: 'create-animation',
        description: 'Create an animated composition with common motion graphics elements'
      },
      {
        name: 'setup-project',
        description: 'Set up a new project with standard folder structure'
      }
    ]
  };
});

// Get prompt handler
server.setRequestHandler(GetPromptRequestSchema, async (request) => {
  const { name } = request.params;

  if (name === 'create-animation') {
    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Help me create an animated composition. I want to add text with entrance animations, shapes, and smooth transitions.'
          }
        }
      ]
    };
  } else if (name === 'setup-project') {
    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Set up a new After Effects project with organized folders for footage, compositions, and precomps.'
          }
        }
      ]
    };
  }

  return {
    messages: []
  };
});

// Main entry point
async function main() {
  logger.info('Starting AE-MCP server...');

  const transport = new StdioServerTransport();

  await server.connect(transport);

  logger.info('AE-MCP server running');
}

main().catch((error) => {
  logger.error('Fatal error', { error: String(error) });
  process.exit(1);
});
