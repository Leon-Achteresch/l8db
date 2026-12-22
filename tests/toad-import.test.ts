import { expect, test } from "bun:test";
import { isToadExport, parseToadExport } from "../src/lib/toad-import";

const xml = `<ToadOracle>
  <ConnectionHierarchy><DbPlatform name="Oracle"><Connections>
    <Connection type="Oracle">
      <User>
        <![CDATA[SCOTT]]>
      </User>
      <Server>TESTDB</Server>
      <Favorite>True</Favorite>
      <Host/><Sid/><Port/>
    </Connection>
    <Connection type="Oracle">
      <User><![CDATA[DEV]]></User>
      <Server>192.0.2.10:1521/DEVDB</Server>
      <Host>192.0.2.10</Host>
      <Sid>DEVDB</Sid>
      <Port>1521</Port>
      <Favorite>False</Favorite>
    </Connection>
    <Connection type="Oracle"><User/><Server>X</Server></Connection>
  </Connections></DbPlatform></ConnectionHierarchy>
</ToadOracle>`;

test("detects toad export and maps tns alias and direct host", () => {
  expect(isToadExport(xml)).toBe(true);
  expect(isToadExport('{"format":"l8db-connections"}')).toBe(false);
  const [alias, direct, broken] = parseToadExport(xml);
  expect(alias).toMatchObject({
    name: "SCOTT@TESTDB",
    kind: "oracle",
    favorite: true,
    connectionString: "oracle://SCOTT@TESTDB/?connect_string=TESTDB",
  });
  expect(direct).toMatchObject({
    name: "DEV@192.0.2.10:1521/DEVDB",
    connectionString: "oracle://DEV@192.0.2.10:1521/DEVDB",
  });
  expect(typeof broken).toBe("string");
});
