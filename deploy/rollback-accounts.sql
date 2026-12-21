-- 把多账号版本（v0.2.x）迁移过的库退回单用户版本（v0.1.x）能用的样子。
--
-- 什么时候用：升级到多账号版本后要回滚到旧镜像。旧镜像读不了新表（app_state 没有 id 列），
-- 不先退回表结构，旧镜像会一直报错。
--
-- 做的事：删掉多账号版本的表（账号、登录状态、邀请码，以及按账号存的 7 张数据表），
-- 把迁移时留下的 legacy_* 原样改回原名。退回的是迁移那一刻的数据：
-- 升级之后在任何账号里做的改动、新注册的账号，都会丢掉。
--
-- 用法（服务器上，先停应用，再执行，再换回旧镜像）：
--   docker compose -f docker-compose.prod.yml stop app
--   docker exec -i nextstep_db psql -U nextstep -d nextstep -v ON_ERROR_STOP=1 < rollback-accounts.sql
--
-- 整个脚本是一个事务：legacy_* 表不全（比如已经手动删过）就会报错，什么都不改。

begin;

do $$
declare
  t text;
begin
  foreach t in array array['app_state', 'stages', 'tasks', 'artifacts', 'events', 'outcomes', 'messages'] loop
    if to_regclass('legacy_' || t) is null then
      raise exception '找不到 legacy_%：迁移前的旧表已经不在了，没法用这个脚本回滚，请用备份恢复', t;
    end if;
  end loop;
end $$;

drop table app_state, stages, tasks, artifacts, events, outcomes, messages, sessions, invites, users;

do $$
declare
  t text;
  i text;
begin
  foreach t in array array['app_state', 'stages', 'tasks', 'artifacts', 'events', 'outcomes', 'messages'] loop
    execute format('alter table %I rename to %I', 'legacy_' || t, t);
    -- 索引也改回原名（迁移时加了 legacy_ 前缀）
    for i in select indexname from pg_indexes where schemaname = current_schema() and tablename = t and indexname like 'legacy\_%' loop
      execute format('alter index %I rename to %I', i, substr(i, 8));
    end loop;
  end loop;
end $$;

commit;
