import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import {
  type Block,
  type SourceNode,
  type Reorder,
  nothingCarried,
  type Pairing,
} from './preserve-types'
import { correspondence } from './preserve-alignment'
import { parentKey } from './preserve-list'

export class MoveOrigins {
  current?: WeakSet<ProseNode>
  private origins?: WeakMap<ProseNode, number[]>

  constructor(
    private readonly baseline: ProseNode,
    private readonly blocks: readonly Block[],
    private readonly blockForms: string[],
  ) {}

  // After Undo, a moved node that is the loaded document's own, back in its place, was not moved.
  carries(node: ProseNode, before: ProseNode | null | undefined): boolean {
    if (!this.current || node === before) return false
    return (
      this.current.has(node) ||
      (!node.isTextblock &&
        node.children.some((child, index) =>
          this.carries(child, before?.maybeChild(index)),
        ))
    )
  }

  private originIndex(): WeakMap<ProseNode, number[]> {
    if (this.origins) return this.origins
    const origins = new WeakMap<ProseNode, number[]>()
    const visit = (node: ProseNode, path: number[]) =>
      node.forEach((child, _, index) => {
        const at = [...path, index]
        origins.set(child, at)
        if (!child.isTextblock && !child.isLeaf && child.type.name !== 'table')
          visit(child, at)
      })
    visit(this.baseline, [])
    return (this.origins = origins)
  }

  // A moved top-level block still in the baseline is paired with its own original first, so a copy of its text elsewhere cannot take its source; back beside a former neighbour it is paired in place.
  pairing(doc: ProseNode, current: string[]): Pairing {
    const moves = this.current
    if (!moves || this.baseline.childCount !== this.blocks.length)
      return {
        positions: correspondence(this.blockForms, current),
        carried: nothingCarried,
      }
    const origins = this.originIndex()
    const pinned = new Map<number, number>()
    doc.forEach((node, _, index) => {
      if (moves.has(node)) {
        const origin = origins.get(node)
        if (origin?.length === 1) pinned.set(index, origin[0]!)
      }
    })
    if (!pinned.size) {
      const positions = correspondence(this.blockForms, current)
      return {
        positions,
        carried: {
          moved: pinned,
          children: true,
          within: this.within(doc, positions, current),
        },
      }
    }
    const taken = new Set(pinned.values())
    const before = this.blocks.flatMap((_, index) =>
      taken.has(index) ? [] : [index],
    )
    const after = current.flatMap((_, index) =>
      pinned.has(index) ? [] : [index],
    )
    const present = new Map<number, number>()
    for (const index of after) {
      const origin = origins.get(doc.child(index))
      if (origin?.length === 1) present.set(index, origin[0]!)
    }
    const kept = new Set(present.values())
    const matched = correspondence(
      before.map((index) =>
        kept.has(index)
          ? `${this.blockForms[index]!}\u0000${index}`
          : this.blockForms[index]!,
      ),
      after.map((index) =>
        present.has(index)
          ? `${current[index]!}\u0000${present.get(index)!}`
          : current[index]!,
      ),
    )
    const positions: Array<number | undefined> = new Array(current.length)
    after.forEach((index, at) => {
      const match = matched[at]
      if (match !== undefined) positions[index] = before[match]
    })
    const next: number[] = new Array(current.length)
    let following = this.blocks.length
    for (let index = current.length - 1; index >= 0; index--) {
      next[index] = following
      if (positions[index] !== undefined) following = positions[index]!
    }
    // A carried block between two of them in source order is in its own place, as after Undo, even when blocks around it were deleted.
    const own = (index: number) => {
      const origin = origins.get(doc.child(index))
      return origin?.length === 1 ? origin[0]! : undefined
    }
    const above: number[] = new Array(current.length)
    let upper = this.blocks.length
    for (let index = current.length - 1; index >= 0; index--) {
      above[index] = upper
      upper = own(index) ?? upper
    }
    const moved = new Map<number, number>()
    let last = -1
    let lower = -1
    for (let index = 0; index < current.length; index++) {
      const origin = pinned.get(index)
      const inOrder = origin! > lower && origin! < above[index]!
      lower = own(index) ?? lower
      if (origin === undefined) {
        if (positions[index] !== undefined) last = positions[index]!
      } else if (origin > last && origin < next[index]! && inOrder) {
        positions[index] = origin
        last = origin
      } else moved.set(index, origin)
    }
    return {
      positions,
      carried: {
        moved,
        children: true,
        within: this.within(doc, positions, current),
      },
    }
  }

  private within(
    doc: ProseNode,
    positions: Array<number | undefined>,
    current: string[],
  ): Set<number> {
    const within = new Set<number>()
    positions.forEach((position, index) => {
      const node = doc.child(index)
      if (
        position !== undefined &&
        this.blocks[position]!.form === current[index] &&
        this.carries(node, this.baseline.child(position))
      )
        within.add(index)
    })
    return within
  }

  carriedChildren(node: ProseNode, original: number): Reorder | undefined {
    const moves = this.current
    if (!moves || this.baseline.childCount !== this.blocks.length) return
    const origins = this.originIndex()
    let reorder: Reorder | undefined
    const walk = (
      current: ProseNode,
      path: number[],
      ast: SourceNode | undefined,
    ) => {
      if (!ast?.children || ast.position?.start.offset == null) return
      current.forEach((child, _, index) => {
        let from = index
        const origin = moves.has(child) ? origins.get(child) : undefined
        if (
          origin?.length === path.length + 1 &&
          origin.every((step, at) => at === path.length || step === path[at])
        ) {
          from = origin.at(-1)!
          if (from !== index) {
            reorder ??= new Map()
            const key = parentKey(ast)
            if (!reorder.has(key)) reorder.set(key, new Map())
            reorder.get(key)!.set(index, from)
          }
        }
        if (!child.isTextblock && !child.isLeaf && child.type.name !== 'table')
          walk(child, [...path, from], ast.children![from])
      })
    }
    walk(node, [original], this.blocks[original]!.ast)
    return reorder
  }
}
