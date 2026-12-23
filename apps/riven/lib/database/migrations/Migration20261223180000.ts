import { Migration } from "@mikro-orm/migrations";

export class Migration20261223180000 extends Migration {
  override up(): void | Promise<void> {
    this.addSql(
      `alter table "blacklisted_stream" add column "expires_at" timestamptz null;`,
    );
  }

  override down(): void | Promise<void> {
    this.addSql(`alter table "blacklisted_stream" drop column "expires_at";`);
  }
}
