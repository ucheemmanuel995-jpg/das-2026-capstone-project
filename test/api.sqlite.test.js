import { defineApiSuite } from './helpers/apiSuite.js';
import { backends } from './helpers/repositoryFactories.js';

defineApiSuite(...backends.find(([name]) => name === 'sqlite'));
