import { withFileSignal } from './files'
import type { FormatHandler, FormatOutput, SavedText } from './formats'
import { DiagramStore } from './mermaid'
import type {
  ClipboardOutput,
  PrintableDocument,
  PrintableOptions,
} from './types'
import type { SessionCapture } from './session'

interface OutputRuntime extends FormatOutput {
  handler(): FormatHandler
  assertAlive(): void
  assertCaptured(captured: SessionCapture, aborted?: boolean): void
}

export class EditorOutput {
  private readonly exportControllers = new Set<AbortController>()
  private readonly continuing = new Set<AbortController>()
  constructor(private readonly runtime: OutputRuntime) {}

  cancel(): void {
    for (const controller of this.exportControllers) controller.abort()
    this.exportControllers.clear()
  }

  destroy(): void {
    this.cancel()
    for (const controller of this.continuing) controller.abort()
    this.continuing.clear()
  }

  private async exportContent<T>(
    captured: SessionCapture,
    operation: (signal: AbortSignal) => Promise<T>,
    continues = false,
  ): Promise<T> {
    const controller = new AbortController()
    const controllers = continues ? this.continuing : this.exportControllers
    controllers.add(controller)
    try {
      return await withFileSignal(
        operation(controller.signal),
        controller.signal,
      )
    } finally {
      controllers.delete(controller)
      if (continues) this.runtime.assertAlive()
      else this.runtime.assertCaptured(captured, controller.signal.aborted)
    }
  }

  async printable(
    snapshot: SavedText,
    captured: SessionCapture,
    { exportImage, missingImages, onEdit }: PrintableOptions,
  ): Promise<PrintableDocument> {
    const handler = this.runtime.handler()
    const doc = this.runtime.exportDocument(snapshot.text)
    const continues = onEdit === 'continue'
    // A load or an edit drops diagrams from the editor's store, which would fail the ones this page still waits for.
    const diagrams = continues ? new DiagramStore() : this.runtime.diagrams()
    if (!continues) diagrams.reconcile(doc)
    const output = await this.exportContent(
      captured,
      (signal) =>
        handler.print({
          text: snapshot.text,
          doc,
          signal,
          output: this.runtime,
          images: exportImage ? { exportImage } : this.runtime.images(),
          diagrams,
          missingImages,
        }),
      continues,
    )
    return Object.freeze({
      documentId: snapshot.documentId,
      generation: snapshot.generation,
      revision: snapshot.revision,
      format: snapshot.format,
      html: output.html,
      styles: output.styles,
      assets: Object.freeze(
        output.assets.map((asset) =>
          Object.freeze({
            ...asset,
            bytes: new Uint8Array(asset.bytes),
          }),
        ),
      ),
      warnings: Object.freeze(
        output.warnings.map((warning) => Object.freeze({ ...warning })),
      ),
    })
  }

  clipboard(
    snapshot: SavedText,
    captured: SessionCapture,
    all: boolean,
  ): Promise<ClipboardOutput> {
    const { documentId, generation, revision } = captured
    return this.runtime.handler().clipboard({
      snapshot,
      all,
      version: { documentId, generation, revision },
      output: this.runtime,
      run: (operation) => this.exportContent(captured, operation),
      assertCurrent: () => this.runtime.assertCaptured(captured),
    })
  }
}
