'use client';

import { deleteRule, getRules, saveRule } from '@/data/api';
import { useResource } from '@/lib/use-resource';
import { useToast } from '@/components/ui/Toast';
import { RulesScreen } from './RulesScreen';

export function RulesContainer() {
  const res = useResource(getRules);
  const toast = useToast();
  return (
    <RulesScreen
      data={res.data}
      loading={res.loading}
      error={res.error}
      onReload={() => void res.reload()}
      onSave={async (input) => {
        await saveRule(input);
        await res.reload();
        toast({ title: input.rule_id ? 'Rule saved' : 'Rule added', description: input.enabled ? 'Sessions get it with their next prompt.' : 'It is off for now.' });
      }}
      onDelete={async (id) => {
        await deleteRule(id);
        await res.reload();
        toast({ title: 'Rule deleted', description: 'Sessions stop receiving it from their next prompt.' });
      }}
      onToggle={async (rule, enabled) => {
        try {
          await saveRule({ rule_id: rule.rule_id, project_slug: rule.project_slug, body: rule.body, enabled });
          await res.reload();
          toast({ title: enabled ? 'Rule on' : 'Rule off', description: enabled ? 'Sent from the next prompt.' : 'No longer sent.', tone: 'info' });
        } catch (e) {
          toast({ title: "Couldn't change the rule", description: e instanceof Error ? e.message : 'Nothing changed. Try again.', tone: 'error' });
        }
      }}
    />
  );
}
