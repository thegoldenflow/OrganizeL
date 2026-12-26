import type { Artifact } from '../data/types'

/*
 * 撤销采用（整合 P5，F04 的回退）。界面上用“回到采用前的那份状态”来撤销（步骤、任务、成果的状态都还原），
 * 这里补上原版没有的两件事：
 *   - 撤销这件事本身留在行为记录里（只增不减，统计按记录重算），不当作没发生过；
 *   - 应用外已经发生的事撤不回：消息如果已经发出去了，提示本人自己处理，不假装撤回。
 */

export type AdoptUse = NonNullable<Artifact['use']>

export const useOf = (art: Pick<Artifact, 'use' | 'title'>): AdoptUse => art.use ?? (art.title.startsWith('拆解：') ? 'steps' : 'result')

export function adoptUndo(art: Pick<Artifact, 'id' | 'taskId' | 'use' | 'title'>) {
  const use = useOf(art)
  return {
    /** 追加到行为记录的一条（state/activityRules 之外单独记：撤销是用整份快照还原的） */
    activity: { type: 'undo' as const, taskId: art.taskId, data: { what: 'adopt', use, artifactId: art.id } },
    toast:
      use === 'step'
        ? '已撤销，消息回到“没写好”。如果已经发出去了，应用撤不回，需要你自己处理'
        : use === 'steps'
          ? '已撤销，步骤回到采用前的样子'
          : '已撤销，回到采用前的状态',
  }
}
