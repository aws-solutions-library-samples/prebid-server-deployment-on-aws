// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Guards two properties of the prebid config upload to S3:
//  1. The upload custom resource carries a content hash of the files it uploads,
//     so CloudFormation re-runs the upload whenever any config file changes, not
//     only when SOLUTION_VERSION changes.
//  2. Each ECS service depends on that custom resource, so the rollout starts only
//     after the new config is in S3 (tasks read their config from S3 at startup).

import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { prebidServerTemplate } from "../../test-helpers";
import {
  computeConfigFilesHash,
  UPLOADED_CONFIG_DIRECTORIES,
} from "../../../lib/prebid_server/container-image-construct";
import * as constants from "../../../lib/shared/stack-constants";

const template = prebidServerTemplate();
const resources = template.toJSON().Resources as Record<string, any>;

function uploadCrLogicalId(): string {
  const ids = Object.keys(resources).filter(
    (id) => resources[id].Properties?.docker_configs_bucket_name !== undefined &&
      resources[id].Properties?.ServiceToken !== undefined,
  );
  expect(ids).toHaveLength(1);
  return ids[0];
}

function dependsOn(id: string): string[] {
  const d = resources[id].DependsOn;
  if (d === undefined) return [];
  return Array.isArray(d) ? d : [d];
}

describe("config upload custom resource — content hash", () => {
  it("carries config_files_hash equal to the hash of the Lambda package's config directories", () => {
    const props = resources[uploadCrLogicalId()].Properties;
    expect(props.config_files_hash).toMatch(/^[0-9a-f]{64}$/);
    const expected = computeConfigFilesHash(path.join(constants.CUSTOM_RESOURCES_PATH, "prebid_configs_lambda"));
    expect(props.config_files_hash).toBe(expected);
  });

  it("is not the hash of an empty file set, so the check fails when the config directories are missing", () => {
    // deployment/copy-prebid-configs.sh copies the config directories into the Lambda package.
    // Without them both sides of the previous test hash zero files and agree trivially.
    const emptySetHash = crypto.createHash("sha256").digest("hex");
    const props = resources[uploadCrLogicalId()].Properties;
    expect(props.config_files_hash).not.toBe(emptySetHash);
  });

  it("covers the same directories the upload Lambda copies", () => {
    const lambdaSrc = fs.readFileSync(
      path.join(constants.CUSTOM_RESOURCES_PATH, "prebid_configs_lambda", "upload_prebid_configs.py"),
      "utf-8",
    );
    const pyDirs = [...lambdaSrc.matchAll(/\("([\w-]+)",\s*"[^"]+"\)/g)].map((m) => m[1]).sort();
    expect(pyDirs.length).toBeGreaterThan(0);
    expect([...UPLOADED_CONFIG_DIRECTORIES].sort()).toEqual(pyDirs);
  });
});

describe("computeConfigFilesHash", () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cfg-hash-"));
    fs.mkdirSync(path.join(tmp, "default-config"));
    fs.mkdirSync(path.join(tmp, "stored_requests", "nested"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "default-config", "prebid-config.yaml"), "adapters:\n  magnite:\n    enabled: true\n");
    fs.writeFileSync(path.join(tmp, "default-config", "README.md"), "readme\n");
    fs.writeFileSync(path.join(tmp, "stored_requests", "nested", "req.json"), "{}\n");
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("is deterministic for identical contents", () => {
    expect(computeConfigFilesHash(tmp)).toBe(computeConfigFilesHash(tmp));
  });

  it("changes when a config file's contents change", () => {
    const before = computeConfigFilesHash(tmp);
    fs.writeFileSync(
      path.join(tmp, "default-config", "prebid-config.yaml"),
      "adapters:\n  magnite:\n    enabled: true\n    endpoint: https://exapi-us-east.rubiconproject.com/a/api/exchange\n",
    );
    expect(computeConfigFilesHash(tmp)).not.toBe(before);
  });

  it("changes when a file in a nested directory changes", () => {
    const before = computeConfigFilesHash(tmp);
    fs.writeFileSync(path.join(tmp, "stored_requests", "nested", "req.json"), '{"id":1}\n');
    expect(computeConfigFilesHash(tmp)).not.toBe(before);
  });

  it("changes when a file is renamed with the same contents", () => {
    const before = computeConfigFilesHash(tmp);
    fs.renameSync(
      path.join(tmp, "stored_requests", "nested", "req.json"),
      path.join(tmp, "stored_requests", "nested", "req2.json"),
    );
    expect(computeConfigFilesHash(tmp)).not.toBe(before);
  });

  it("includes README.md, because the upload Lambda uploads it too", () => {
    const before = computeConfigFilesHash(tmp);
    fs.writeFileSync(path.join(tmp, "default-config", "README.md"), "changed\n");
    expect(computeConfigFilesHash(tmp)).not.toBe(before);
  });

  it("ignores timestamps", () => {
    const before = computeConfigFilesHash(tmp);
    const past = new Date("2001-01-01T00:00:00Z");
    fs.utimesSync(path.join(tmp, "default-config", "prebid-config.yaml"), past, past);
    expect(computeConfigFilesHash(tmp)).toBe(before);
  });

  it("ignores files outside the uploaded directories", () => {
    const before = computeConfigFilesHash(tmp);
    fs.writeFileSync(path.join(tmp, "upload_prebid_configs.py"), "# not uploaded\n");
    fs.mkdirSync(path.join(tmp, "unrelated"));
    fs.writeFileSync(path.join(tmp, "unrelated", "x.txt"), "x\n");
    expect(computeConfigFilesHash(tmp)).toBe(before);
  });
});

describe("ECS services wait for the config upload", () => {
  const crId = uploadCrLogicalId();
  const serviceIds = Object.keys(resources).filter((id) => resources[id].Type === "AWS::ECS::Service");

  it("finds both ECS services (ALB and CloudFront entry deployments)", () => {
    expect(serviceIds).toHaveLength(2);
  });

  it("each ECS service has DependsOn the config upload custom resource", () => {
    for (const id of serviceIds) {
      expect(dependsOn(id)).toContain(crId);
    }
  });

  it("control: resources not wired to the upload do not depend on it", () => {
    // Shows the DependsOn check discriminates: the ECS cluster and the service's
    // auto-scaling target exist in the same template but are not wired to the
    // upload, so the assertion above cannot pass for every resource by accident.
    const clusterIds = Object.keys(resources).filter((id) => resources[id].Type === "AWS::ECS::Cluster");
    const scalableTargetIds = Object.keys(resources).filter(
      (id) => resources[id].Type === "AWS::ApplicationAutoScaling::ScalableTarget",
    );
    expect(clusterIds.length).toBeGreaterThan(0);
    expect(scalableTargetIds.length).toBeGreaterThan(0);
    for (const id of [...clusterIds, ...scalableTargetIds]) {
      expect(dependsOn(id)).not.toContain(crId);
    }
  });
});
