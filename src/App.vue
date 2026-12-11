<template>
  <v-app>
    <router-view />
    <Toast />
  </v-app>
</template>

<script setup>
  import { useTheme } from 'vuetify'
  import { onBeforeUnmount, onMounted } from 'vue'
  import { useToastStore } from '@/stores/toast'
  import { installAssetDrop } from './asset-drop.js'
  // pictures, video and models dropped anywhere on the page go into the local asset store
  let stopDrop = null
  onMounted(() => {
    const toast = useToastStore()
    stopDrop = installAssetDrop(window, (text, bad) => { console.log('asset:', text); if (bad) toast.warning(text); else toast.show({ message: text, type: 'success', timeout: 6000 }) })
  })
  onBeforeUnmount(() => { if (stopDrop) stopDrop() })
  const theme = useTheme()
  theme.global.name.value = 'light';
</script>
