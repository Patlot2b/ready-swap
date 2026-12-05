import profile from '../config/ammora/giwa-almm-unified-v1.json';
import {
  createAmmoraDeploymentSource,
  giwaSepoliaAutoRouteDeployment,
  type AmmoraDeployment,
} from '@ammora-protocol/sdk';
import { getAddress, type Address } from 'viem';

const address = (value: string): Address => getAddress(value.toLowerCase());
const catalog = giwaSepoliaAutoRouteDeployment;

const selected: AmmoraDeployment = {
  ...catalog,
  startBlock: BigInt(profile.deploymentBlock),
  contracts: {
    ...catalog.contracts,
    liquidityMarketMaker: {
      deployer: address(profile.deployer),
      factory: address(profile.factory),
      positionManager: address(profile.manager),
      rewardManager: address(profile.reward),
      binLens: address(profile.lens),
      limitOrderManager: address(profile.limitOrderManager),
      zapRouter: address(profile.zapRouter),
      oracle: address(profile.oracle),
      marketSyncController: address(profile.marketSyncController),
    },
    policy: { tokenPolicyRegistry: address(profile.registry) },
  },
  security: { runtimeCodeHashes: profile.runtimeCodeHashes },
};

const normalized = createAmmoraDeploymentSource([selected]).resolve(91342);
if (!normalized || profile.id !== 'giwa-almm-unified-v1' || profile.chainId !== 91342) {
  throw new Error('READY SWAP requires the reviewed GIWA unified ALMM profile.');
}

export const ammoraDeployment: AmmoraDeployment = {
  ...normalized,
  startBlock: BigInt(profile.deploymentBlock),
};
export const ammoraRegistryAddress = address(profile.registry);
export const ammoraClientOptions = {
  deploymentSource: createAmmoraDeploymentSource([{
    ...normalized,
    recognized: {
      ...normalized.recognized,
      liquidityMarketMakerFactories: [{
        address: address(profile.factory),
        startBlock: BigInt(profile.deploymentBlock),
        version: profile.id,
        runtimeCodeHash: profile.runtimeCodeHashes[profile.factory.toLowerCase()],
      }],
    },
    runtimeCodeHashes: profile.runtimeCodeHashes,
  }]),
};
