// Disposable only. No database address, credentials or customer data are accepted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const read = file => readFileSync(file, 'utf8');
const version = 'managed-supplier-maker-2026-10-20-v2';
const schema = `
CREATE TABLE users(id VARCHAR(191) PRIMARY KEY, status VARCHAR(30));
CREATE TABLE user_roles(user_id VARCHAR(191), role VARCHAR(30));
CREATE TABLE seller_profiles(id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191), legal_name VARCHAR(50), applicant_type VARCHAR(20), tax_mode VARCHAR(10), payout_account_reference VARCHAR(255));
CREATE TABLE seller_participation_profiles(seller_id VARCHAR(191),participation_route VARCHAR(50),application_stage VARCHAR(50));
CREATE TABLE seller_protected_revisions(seller_id VARCHAR(191),identity_revision INTEGER,bank_revision INTEGER);
CREATE TABLE seller_beneficiary_versions(id VARCHAR(191),seller_id VARCHAR(191),document_id VARCHAR(191),identity_revision INTEGER,verified_by VARCHAR(191));
CREATE TABLE seller_documents(id VARCHAR(191) PRIMARY KEY,seller_id VARCHAR(191),kind VARCHAR(50),status VARCHAR(50),reviewed_by VARCHAR(191),reviewed_at INTEGER,valid_until INTEGER,uploaded_at INTEGER);
CREATE TABLE managed_live_clearances(seller_id VARCHAR(191),owner_id VARCHAR(191),scope_json TEXT,reviewed_by VARCHAR(191),reviewed_at INTEGER);
CREATE TABLE managed_live_activation_decisions(seller_id VARCHAR(191),owner_id VARCHAR(191),source_json TEXT,actor_id VARCHAR(191),created_at INTEGER);
CREATE TABLE audit_logs(action VARCHAR(100),subject_type VARCHAR(50),subject_id VARCHAR(191),actor_id VARCHAR(191),next_json TEXT,created_at INTEGER);
CREATE TABLE form_config_versions(id VARCHAR(191) PRIMARY KEY);
CREATE TABLE operation_transaction_guards(id VARCHAR(191),valid INTEGER CHECK(valid=1));
INSERT INTO users VALUES ('owner','active'),('reviewer','active');
INSERT INTO user_roles VALUES ('owner','seller'),('reviewer','super_admin');
INSERT INTO seller_profiles VALUES ('maker','owner','Test Maker','individual','NONE',NULL);
INSERT INTO seller_participation_profiles VALUES ('maker','managed_maker','approved_for_activation');
INSERT INTO seller_protected_revisions VALUES ('maker',1,1);
INSERT INTO seller_documents VALUES ('file','maker','representative_identity','pending',NULL,NULL,NULL,1);
`;
const records = `
CREATE TABLE retained_detail(id VARCHAR(191) NOT NULL, FOREIGN KEY (id) REFERENCES managed_maker_application_details(id));
INSERT INTO managed_maker_application_details(id,seller_id,government_id_type,government_id_description,identity_document_id,agreement_version,agreement_accepted_at,agreement_accepted_by,agreement_snapshot_json,created_at)
VALUES ('legacy','maker','passport','','file','old-terms',1,'owner','{}',1);
INSERT INTO retained_detail VALUES ('legacy');
`;

function verify(run, rows, upgrade) {
  const snapshot = () => ['managed_maker_application_details','retained_detail','seller_documents','seller_protected_revisions'].map(name => rows('SELECT * FROM '+name));
  const before = snapshot();
  run(upgrade);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => run("INSERT INTO retained_detail VALUES('wrong')"), /foreign key/i);
  assert.throws(() => run("UPDATE managed_maker_application_details SET personal_pan=NULL"), /immutable/);
  assert.throws(() => run("DELETE FROM managed_maker_application_details"), /immutable/);
  const add = (kind, code, terms=version) => "INSERT INTO managed_maker_application_details(id,seller_id,government_id_type,government_id_description,identity_document_id,agreement_version,agreement_accepted_at,agreement_accepted_by,agreement_snapshot_json,created_at) VALUES ('current','maker','"+kind+"','"+code+"',NULL,'"+terms+"',2,'owner','{}',2)";
  for (const value of ['', '  ', '\t']) assert.throws(() => run(add('voter_id',value)),/managed_maker_id_number_required/);
  assert.throws(() => run(add('voter_id','QA-123','old-terms')),/managed_maker_id_number_required/);
  assert.throws(() => run(add('VOTER_ID','QA-123')),/constraint|managed_maker_id_number_required/i);
  run(add('voter_id','QA-123'));
  const revision = Number(rows("SELECT identity_revision FROM seller_protected_revisions WHERE seller_id='maker'")[0]);
  const review = (actor, detail='current', rev=revision) => "INSERT INTO audit_logs VALUES ('seller.application.approved_for_activation','seller','maker','"+actor+"','"+JSON.stringify({actorRole:'super_admin',managedIdentityDetailId:detail,managedIdentityRevision:rev})+"',4)";
  const sources = {identityRevision:revision,bankRevision:1,payeeSource:'seller_identity',bankReference:null,beneficiaryVersionId:null};
  const clearance = (number='QA-123') => "INSERT INTO managed_live_clearances VALUES ('maker','owner','"+JSON.stringify({
    sources,material:{sellerId:'maker',ownerId:'owner',beneficiaryIdentity:{holder:'Test Maker',ownershipBasis:'same_person'},
      identityFacts:{governmentIdType:'voter_id',governmentIdDescription:number}}})+"','reviewer',5)";
  const activate = (id='current') => "INSERT INTO managed_live_activation_decisions VALUES ('maker','owner','"+JSON.stringify({
    agreementVersion:version,acceptedManagedDetailId:id,sources})+"','reviewer',6)";
  const denied = statement => assert.throws(() => run(statement), /managed_live_current_source_required/);
  denied(clearance());
  denied(activate());
  for (const action of [review('owner'),review('reviewer','legacy'),review('reviewer','current',revision+1)])
    assert.throws(() => run(action),/managed_maker_number_review_required/);
  run(review('reviewer'));
  assert.throws(() => run("UPDATE audit_logs SET next_json=NULL"),/managed_maker_number_review_retained/);
  assert.throws(() => run("DELETE FROM audit_logs"),/managed_maker_number_review_retained/);
  denied(clearance('QA-124'));
  denied(activate('legacy'));
  run(clearance());
  run(activate());
  run('UPDATE seller_protected_revisions SET identity_revision=identity_revision+1;');
  sources.identityRevision++;
  denied(clearance());
  denied(activate());
}

const db = new DatabaseSync(':memory:');
try {
  const base = read('drizzle/0068_managed_maker_identity.sql');
  db.exec('PRAGMA foreign_keys=ON;' + schema + base + `
    ALTER TABLE managed_maker_application_details ADD COLUMN agreement_language TEXT;
    ALTER TABLE managed_maker_application_details ADD COLUMN agreement_form_version_id TEXT REFERENCES form_config_versions(id);
    CREATE TRIGGER managed_live_clearance_original BEFORE INSERT ON managed_live_clearances BEGIN SELECT 1; END;
    CREATE TRIGGER managed_live_activation_document_representative_identity BEFORE INSERT ON managed_live_activation_decisions BEGIN SELECT 1; END;
  `+records);
  verify(sql => db.exec(sql), sql => db.prepare(sql).all().map(r => Object.values(r).join('|')),
    'BEGIN IMMEDIATE;\n'+read('drizzle/0183_optional_maker_id_document.sql')+'\nCOMMIT;');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  console.log('SQLite passed');
} finally { db.close(); }

if (process.argv.includes('--mariadb')) {
  const name = 'hb-seller-id-'+randomUUID();
  execFileSync('docker',['run','--pull=never','--detach','--rm','--network','none','--name',name,'--tmpfs','/var/lib/mysql',
    '-e','MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=1','mariadb:10.11.20','--skip-networking','--character-set-server=utf8mb4','--collation-server=utf8mb4_unicode_ci']);
  try {
    const run = (sql, connected=true) => execFileSync('docker',['exec','-i',name,'mariadb','-uroot','--batch','--skip-column-names',...(connected?['isolated']:[])],
      { encoding:'utf8',input:sql+'\n',stdio:'pipe',maxBuffer:5*1024*1024 });
    for (let pass=0;;pass++) {
      try {
        if (execFileSync('docker',['exec',name,'cat','/proc/1/comm'],{encoding:'utf8'}).trim()!=='mariadbd') throw new Error('Starting MariaDB');
        run('CREATE DATABASE isolated;',false);
        break;
      } catch (error) {
        if (pass>=60) throw error;
        await new Promise(resolve=>setTimeout(resolve,500));
      }
    }
    const parity = read('deployment/babal/mariadb-check-parity.sql').split('\n').find(line=>line.includes('ADD CONSTRAINT `hb_ck_managed_maker_application_details_dcaaedcde8`'));
    assert.ok(parity);
    run(schema+read('deployment/babal/mariadb-managed-maker-identity.sql')+'\n'+parity+`
      ALTER TABLE managed_maker_application_details ADD COLUMN agreement_language VARCHAR(8) NULL,
        ADD COLUMN agreement_form_version_id VARCHAR(191) NULL, ADD FOREIGN KEY(agreement_form_version_id) REFERENCES form_config_versions(id);
    `+records);
    verify(run,sql => run(sql).trim().split('\n'),read('deployment/babal/mariadb-optional-maker-id-document.sql'));
    const metadata = read('deployment/babal/check-production-schema.sql').split(',\nreport AS (')[0];
    const missing = run(metadata+" SELECT migration,kind,name FROM results WHERE found<>1 AND (migration='0183' OR (migration IN ('0177','0181') AND name IN ('managed_live_clearance_original','managed_live_activation_document_representative_identity')));");
    assert.equal(missing.trim(),'');
    console.log('MariaDB passed');
  } finally { execFileSync('docker',['stop',name]); }
}
