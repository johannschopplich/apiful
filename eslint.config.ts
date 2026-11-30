import type { ConfigNames, TypedFlatConfigItem } from '@antfu/eslint-config'
import type { FlatConfigComposer } from 'eslint-flat-config-utils'
import antfu from '@antfu/eslint-config'

const config: FlatConfigComposer<TypedFlatConfigItem, ConfigNames> = antfu({
  stylistic: false,
}).append({
  rules: {
    // Ignore rules clashing with Oxfmt
    'unicorn/number-literal-case': 'off',
    'vue/html-closing-bracket-newline': 'off',
    'vue/html-indent': 'off',
    'vue/html-quotes': 'off',
    'vue/html-self-closing': 'off',
    'vue/multiline-html-element-content-newline': 'off',
    'vue/singleline-html-element-content-newline': 'off',

    'ts/no-unsafe-function-type': 'off',
    'jsdoc/multiline-blocks': [
      'error',
      {
        noMultilineBlocks: true,
        minimumLengthForMultiline: 100,
      },
    ],
  },
})

export default config
