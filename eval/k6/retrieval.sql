-- Disposable Dashboard D10 schema only. The rollback removes synthetic corpora.
begin;
set local search_path=public,extensions;
set local statement_timeout='160s';
\if :{?maximum_passages}
\else
\set maximum_passages 50000
\endif
create temp table scale(tenant uuid, actor uuid, documents int, passages int);
insert into scale values
 ('d6100000-0000-4000-8000-000000000001','d6200000-0000-4000-8000-000000000001',100,5000),
 ('d6100000-0000-4000-8000-000000000002','d6200000-0000-4000-8000-000000000002',1000,50000),
 ('d6100000-0000-4000-8000-000000000003','d6200000-0000-4000-8000-000000000003',5000,250000);
delete from scale where passages > :maximum_passages;

insert into auth.users(id,email) select actor,actor::text||'@example.com' from scale;
insert into workspaces(id,name,slug) select tenant,'Fictional K6 '||documents,'fixture-k6-'||documents from scale;
insert into workspace_members(workspace_id,user_id,role) select tenant,actor,'admin' from scale;
insert into workspace_products(workspace_id,product_key,enabled) select tenant,'tech-desk',true from scale;
insert into workspace_product_members select tenant,'tech-desk',actor from scale;
insert into tech_desk_sources(workspace_id,domain,id,name)
 select tenant,'general'::information_domain,tenant,'Fictional K6 sources' from scale;
create temp table docs as select s.tenant,i,md5(s.tenant::text||'doc'||i)::uuid document,md5(s.tenant::text||'version'||i)::uuid version
 from scale s cross join lateral generate_series(1,s.documents) i;
insert into tech_desk_documents(workspace_id,domain,id,source_id,title,restricted)
 select tenant,'general'::information_domain,document,tenant,'Fictional technical dossier '||i,false from docs;
insert into tech_desk_document_versions(workspace_id,document_id,id,version,original_name,processing_status)
 select tenant,document,version,1,'fixture.xlsx','ready'::tech_desk_processing_state from docs;
insert into tech_desk_passages(workspace_id,document_id,version_id,id,ordinal,body)
 select tenant,document,version,md5(version::text||j)::uuid,j-1,
   'Model: '||(case when j=1 and i<=24 then 'QX-'||i||'M' else 'AX-'||(i*50+j)||'P' end)
   ||' | Inlet: 38 mm | Voltage: 230 V | Condition: dry duty'
 from docs cross join generate_series(1,50) j;
-- A bounded 5,000-vector slice per workspace. This measures lexical scaling and a fixed-size semantic lane.
insert into private.tech_desk_embeddings(workspace_id,passage_id,model,embedding)
 select tenant,md5(version::text||j)::uuid,'k6-fixture',array_fill(.1::real,array[1536])::vector
 from docs cross join generate_series(1,50) j where i<=100;
analyze tech_desk_passages;
analyze private.tech_desk_embeddings;

create temp table timings(passages int, documents int, duration_ms float8, found int, wrong_scope int, exact boolean);
do $$
declare s record; r private.tech_desk_requests; started timestamptz; result jsonb; n int; sku text;
begin
 for s in select * from scale order by passages loop
  perform set_config('request.jwt.claim.sub',s.actor::text,true);
  r.workspace_id:=s.tenant; r.operation:='answer'; r.request_id:=gen_random_uuid();
  r.arguments:='{"domain":"general"}';
  for n in 1..(case when s.passages >= 50000 then 15 else 27 end) loop
   sku:='QX-'||((n-1)%24+1)||'M';
   r.hybrid_request:=jsonb_build_object('query',sku,'limit',16);
   started:=clock_timestamp();
   result:=private.d71_retrieve(r,array_fill(.1::real,array[1536])::vector,'k6-fixture')->'passages';
   if n>3 then
    insert into timings select s.passages,s.documents,extract(epoch from clock_timestamp()-started)*1000,
      jsonb_array_length(result),(select count(*) from jsonb_array_elements(result) k
        left join tech_desk_passages p on p.id=(k->>'passageId')::uuid where p.workspace_id is distinct from s.tenant),
      exists(select 1 from jsonb_array_elements(result) k where (k->>'excerpt') like 'Model: '||sku||' |%');
   end if;
  end loop;
 end loop;
end $$;
select jsonb_build_object('passages',passages,'documents',documents,'samples',count(*),'warm',3,'vectorRowsPerWorkspace',5000,
 'medianMs',round(percentile_cont(.5) within group(order by duration_ms)::numeric,2),
 'p95Ms',case when count(*)>=20 then round(percentile_cont(.95) within group(order by duration_ms)::numeric,2) end,
 'averageCandidates',round(avg(found),2),'exactSkuHits',count(*) filter(where exact),'foreignPassages',sum(wrong_scope))
 from timings group by passages,documents order by passages;
rollback;
