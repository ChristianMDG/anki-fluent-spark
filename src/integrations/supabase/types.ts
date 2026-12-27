export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      book_level_estimates: {
        Row: {
          confidence: string | null
          created_at: string | null
          description: string | null
          estimated_level: string
          gutenberg_book_id: number
          id: string
          word_count: number | null
        }
        ComputedFields: never
        Insert: {
          confidence?: string | null
          created_at?: string | null
          description?: string | null
          estimated_level: string
          gutenberg_book_id: number
          id?: string
          word_count?: number | null
        }
        Update: {
          confidence?: string | null
          created_at?: string | null
          description?: string | null
          estimated_level?: string
          gutenberg_book_id?: number
          id?: string
          word_count?: number | null
        }
        Relationships: []
      }
      cards: {
        Row: {
          card_state: string
          cloze: string | null
          created_at: string
          definition: string | null
          due_at: string
          ease_factor: number
          examples: string | null
          exported: boolean
          french: string | null
          fsrs_difficulty: number | null
          fsrs_last_review: string | null
          fsrs_stability: number | null
          fsrs_state: string | null
          fsrs_step: number | null
          grammar: string | null
          id: string
          interval_days: number
          ipa: string | null
          last_grammar_drill_at: string | null
          last_reviewed_at: string | null
          learning_step: number
          level: string | null
          needs_review: boolean
          pos: string | null
          repetitions: number
          source_context: string | null
          source_ref: string | null
          source_type: string | null
          speaking_a1: string | null
          speaking_a2: string | null
          speaking_q1: string | null
          speaking_q2: string | null
          tags: string[]
          user_id: string
          word: string
        }
        ComputedFields: never
        Insert: {
          card_state?: string
          cloze?: string | null
          created_at?: string
          definition?: string | null
          due_at?: string
          ease_factor?: number
          examples?: string | null
          exported?: boolean
          french?: string | null
          fsrs_difficulty?: number | null
          fsrs_last_review?: string | null
          fsrs_stability?: number | null
          fsrs_state?: string | null
          fsrs_step?: number | null
          grammar?: string | null
          id?: string
          interval_days?: number
          ipa?: string | null
          last_grammar_drill_at?: string | null
          last_reviewed_at?: string | null
          learning_step?: number
          level?: string | null
          needs_review?: boolean
          pos?: string | null
          repetitions?: number
          source_context?: string | null
          source_ref?: string | null
          source_type?: string | null
          speaking_a1?: string | null
          speaking_a2?: string | null
          speaking_q1?: string | null
          speaking_q2?: string | null
          tags?: string[]
          user_id: string
          word: string
        }
        Update: {
          card_state?: string
          cloze?: string | null
          created_at?: string
          definition?: string | null
          due_at?: string
          ease_factor?: number
          examples?: string | null
          exported?: boolean
          french?: string | null
          fsrs_difficulty?: number | null
          fsrs_last_review?: string | null
          fsrs_stability?: number | null
          fsrs_state?: string | null
          fsrs_step?: number | null
          grammar?: string | null
          id?: string
          interval_days?: number
          ipa?: string | null
          last_grammar_drill_at?: string | null
          last_reviewed_at?: string | null
          learning_step?: number
          level?: string | null
          needs_review?: boolean
          pos?: string | null
          repetitions?: number
          source_context?: string | null
          source_ref?: string | null
          source_type?: string | null
          speaking_a1?: string | null
          speaking_a2?: string | null
          speaking_q1?: string | null
          speaking_q2?: string | null
          tags?: string[]
          user_id?: string
          word?: string
        }
        Relationships: []
      }
      content_sources: {
        Row: {
          created_at: string
          id: string
          name: string
          notes: string | null
          platform: string
          url: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          notes?: string | null
          platform?: string
          url: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          notes?: string | null
          platform?: string
          url?: string
          user_id?: string
        }
        Relationships: []
      }
      custom_pronunciation_items: {
        Row: {
          analysis: Json | null
          articulation_tip: string
          challenge_category: string
          confusable_alternative: string | null
          created_at: string
          id: string
          ipa: string
          stress_note: string | null
          user_id: string
          word_or_phrase: string
        }
        ComputedFields: never
        Insert: {
          analysis?: Json | null
          articulation_tip: string
          challenge_category: string
          confusable_alternative?: string | null
          created_at?: string
          id?: string
          ipa: string
          stress_note?: string | null
          user_id: string
          word_or_phrase: string
        }
        Update: {
          analysis?: Json | null
          articulation_tip?: string
          challenge_category?: string
          confusable_alternative?: string | null
          created_at?: string
          id?: string
          ipa?: string
          stress_note?: string | null
          user_id?: string
          word_or_phrase?: string
        }
        Relationships: []
      }
      daily_goals: {
        Row: {
          created_at: string
          date: string
          id: string
          target_count: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          date?: string
          id?: string
          target_count?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          date?: string
          id?: string
          target_count?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      fluency_recordings: {
        Row: {
          accuracy: number | null
          comprehension_score: string | null
          confidence_rating: number | null
          created_at: string
          duration_seconds: number
          exercise_type: string
          fluency_rating: number | null
          hesitation_rating: number | null
          id: string
          pinned: boolean
          prompt_text: string
          rhythm_ratio: number | null
          segment_end: number | null
          segment_start: number | null
          session_id: string | null
          source_video_id: string | null
          storage_path: string | null
          target_text: string | null
          user_id: string
          week_theme: string
        }
        ComputedFields: never
        Insert: {
          accuracy?: number | null
          comprehension_score?: string | null
          confidence_rating?: number | null
          created_at?: string
          duration_seconds?: number
          exercise_type: string
          fluency_rating?: number | null
          hesitation_rating?: number | null
          id?: string
          pinned?: boolean
          prompt_text?: string
          rhythm_ratio?: number | null
          segment_end?: number | null
          segment_start?: number | null
          session_id?: string | null
          source_video_id?: string | null
          storage_path?: string | null
          target_text?: string | null
          user_id: string
          week_theme?: string
        }
        Update: {
          accuracy?: number | null
          comprehension_score?: string | null
          confidence_rating?: number | null
          created_at?: string
          duration_seconds?: number
          exercise_type?: string
          fluency_rating?: number | null
          hesitation_rating?: number | null
          id?: string
          pinned?: boolean
          prompt_text?: string
          rhythm_ratio?: number | null
          segment_end?: number | null
          segment_start?: number | null
          session_id?: string | null
          source_video_id?: string | null
          storage_path?: string | null
          target_text?: string | null
          user_id?: string
          week_theme?: string
        }
        Relationships: [
          {
            foreignKeyName: "fluency_recordings_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "fluency_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fluency_recordings_source_video_id_fkey"
            columns: ["source_video_id"]
            isOneToOne: false
            referencedRelation: "shadowing_videos"
            referencedColumns: ["id"]
          },
        ]
      }
      fluency_sessions: {
        Row: {
          completed_at: string | null
          created_at: string
          id: string
          journey_cell_id: string | null
          session_length: string
          source_video_id: string | null
          user_id: string
          week_theme: string
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          created_at?: string
          id?: string
          journey_cell_id?: string | null
          session_length: string
          source_video_id?: string | null
          user_id: string
          week_theme?: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          id?: string
          journey_cell_id?: string | null
          session_length?: string
          source_video_id?: string | null
          user_id?: string
          week_theme?: string
        }
        Relationships: [
          {
            foreignKeyName: "fluency_sessions_journey_cell_id_fkey"
            columns: ["journey_cell_id"]
            isOneToOne: false
            referencedRelation: "journey_cells"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fluency_sessions_source_video_id_fkey"
            columns: ["source_video_id"]
            isOneToOne: false
            referencedRelation: "shadowing_videos"
            referencedColumns: ["id"]
          },
        ]
      }
      journey_cells: {
        Row: {
          complexity_level: number
          created_at: string
          id: string
          sessions_completed: number
          situation: Database["public"]["Enums"]["journey_situation"]
          status: Database["public"]["Enums"]["journey_status"]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          complexity_level: number
          created_at?: string
          id?: string
          sessions_completed?: number
          situation: Database["public"]["Enums"]["journey_situation"]
          status?: Database["public"]["Enums"]["journey_status"]
          updated_at?: string
          user_id: string
        }
        Update: {
          complexity_level?: number
          created_at?: string
          id?: string
          sessions_completed?: number
          situation?: Database["public"]["Enums"]["journey_situation"]
          status?: Database["public"]["Enums"]["journey_status"]
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      learner_profile: {
        Row: {
          created_at: string
          current_level: Database["public"]["Enums"]["cefr_level"]
          id: string
          interests: string[]
          learning_goals: string[]
          level_updated_at: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          current_level?: Database["public"]["Enums"]["cefr_level"]
          id?: string
          interests?: string[]
          learning_goals?: string[]
          level_updated_at?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          current_level?: Database["public"]["Enums"]["cefr_level"]
          id?: string
          interests?: string[]
          learning_goals?: string[]
          level_updated_at?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      learner_weak_points: {
        Row: {
          created_at: string
          example: string
          id: string
          last_seen_at: string
          occurrences: number
          resolved: boolean
          tag: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          example?: string
          id?: string
          last_seen_at?: string
          occurrences?: number
          resolved?: boolean
          tag: string
          user_id: string
        }
        Update: {
          created_at?: string
          example?: string
          id?: string
          last_seen_at?: string
          occurrences?: number
          resolved?: boolean
          tag?: string
          user_id?: string
        }
        Relationships: []
      }
      lessons: {
        Row: {
          card_id: string
          content: NonNullable<Json>
          created_at: string
          id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          card_id: string
          content: NonNullable<Json>
          created_at?: string
          id?: string
          user_id: string
        }
        Update: {
          card_id?: string
          content?: NonNullable<Json>
          created_at?: string
          id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lessons_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: true
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      pronunciation_practice_sessions: {
        Row: {
          activity: string
          ai_suggestion_available: boolean
          ai_suggestion_ipa: string | null
          client_event_id: string
          grammatical_variant: string | null
          id: string
          lexical_outcome: string
          practiced_at: string
          reference_source: string | null
          reference_status: string | null
          selected_accent: string | null
          sense: string | null
          user_id: string
          word: string
        }
        ComputedFields: never
        Insert: {
          activity?: string
          ai_suggestion_available?: boolean
          ai_suggestion_ipa?: string | null
          client_event_id: string
          grammatical_variant?: string | null
          id?: string
          lexical_outcome: string
          practiced_at?: string
          reference_source?: string | null
          reference_status?: string | null
          selected_accent?: string | null
          sense?: string | null
          user_id: string
          word: string
        }
        Update: {
          activity?: string
          ai_suggestion_available?: boolean
          ai_suggestion_ipa?: string | null
          client_event_id?: string
          grammatical_variant?: string | null
          id?: string
          lexical_outcome?: string
          practiced_at?: string
          reference_source?: string | null
          reference_status?: string | null
          selected_accent?: string | null
          sense?: string | null
          user_id?: string
          word?: string
        }
        Relationships: []
      }
      pronunciation_progress: {
        Row: {
          category: string
          clear_count: number
          confusable_count: number
          id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          category: string
          clear_count?: number
          confusable_count?: number
          id?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          category?: string
          clear_count?: number
          confusable_count?: number
          id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      reading_bookmarks: {
        Row: {
          chunk_index: number
          created_at: string
          gutenberg_book_id: number
          id: string
          label: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          chunk_index: number
          created_at?: string
          gutenberg_book_id: number
          id?: string
          label?: string
          user_id: string
        }
        Update: {
          chunk_index?: number
          created_at?: string
          gutenberg_book_id?: number
          id?: string
          label?: string
          user_id?: string
        }
        Relationships: []
      }
      reading_preferences: {
        Row: {
          font_size: string
          line_spacing: string
          read_aloud_rate: number
          theme: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          font_size?: string
          line_spacing?: string
          read_aloud_rate?: number
          theme?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          font_size?: string
          line_spacing?: string
          read_aloud_rate?: number
          theme?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      reading_progress: {
        Row: {
          book_title: string
          current_chunk_index: number
          gutenberg_book_id: number
          id: string
          total_chunks: number
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          book_title: string
          current_chunk_index?: number
          gutenberg_book_id: number
          id?: string
          total_chunks?: number
          updated_at?: string | null
          user_id: string
        }
        Update: {
          book_title?: string
          current_chunk_index?: number
          gutenberg_book_id?: number
          id?: string
          total_chunks?: number
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      review_logs: {
        Row: {
          card_id: string
          difficulty_after: number | null
          duration_ms: number | null
          evidence_type: string
          grade: string
          id: string
          is_new_card: boolean
          previous_state: string | null
          reviewed_at: string
          stability_after: number | null
          state_after: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          card_id: string
          difficulty_after?: number | null
          duration_ms?: number | null
          evidence_type?: string
          grade: string
          id?: string
          is_new_card?: boolean
          previous_state?: string | null
          reviewed_at?: string
          stability_after?: number | null
          state_after?: string | null
          user_id: string
        }
        Update: {
          card_id?: string
          difficulty_after?: number | null
          duration_ms?: number | null
          evidence_type?: string
          grade?: string
          id?: string
          is_new_card?: boolean
          previous_state?: string | null
          reviewed_at?: string
          stability_after?: number | null
          state_after?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_logs_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      shadowing_notes: {
        Row: {
          card_id: string | null
          context: string | null
          created_at: string
          id: string
          user_id: string
          video_id: string
          word: string
        }
        ComputedFields: never
        Insert: {
          card_id?: string | null
          context?: string | null
          created_at?: string
          id?: string
          user_id: string
          video_id: string
          word: string
        }
        Update: {
          card_id?: string | null
          context?: string | null
          created_at?: string
          id?: string
          user_id?: string
          video_id?: string
          word?: string
        }
        Relationships: [
          {
            foreignKeyName: "shadowing_notes_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shadowing_notes_video_id_fkey"
            columns: ["video_id"]
            isOneToOne: false
            referencedRelation: "shadowing_videos"
            referencedColumns: ["id"]
          },
        ]
      }
      shadowing_videos: {
        Row: {
          created_at: string
          duration_seconds: number | null
          id: string
          last_watched_at: string | null
          retell_skipped_count: number
          source_type: string
          source_url: string | null
          storage_path: string | null
          thumbnail_url: string | null
          title: string | null
          user_id: string
          watch_duration_seconds: number
          youtube_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          duration_seconds?: number | null
          id?: string
          last_watched_at?: string | null
          retell_skipped_count?: number
          source_type: string
          source_url?: string | null
          storage_path?: string | null
          thumbnail_url?: string | null
          title?: string | null
          user_id: string
          watch_duration_seconds?: number
          youtube_id?: string | null
        }
        Update: {
          created_at?: string
          duration_seconds?: number | null
          id?: string
          last_watched_at?: string | null
          retell_skipped_count?: number
          source_type?: string
          source_url?: string | null
          storage_path?: string | null
          thumbnail_url?: string | null
          title?: string | null
          user_id?: string
          watch_duration_seconds?: number
          youtube_id?: string | null
        }
        Relationships: []
      }
      vocabulary_practice_events: {
        Row: {
          activity: string
          card_id: string
          created_at: string
          difficulty: number
          direction: string | null
          duration_ms: number | null
          evaluator: string
          feedback: NonNullable<Json>
          id: string
          outcome: string
          prompt: string | null
          response: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          activity: string
          card_id: string
          created_at?: string
          difficulty?: number
          direction?: string | null
          duration_ms?: number | null
          evaluator?: string
          feedback?: NonNullable<Json>
          id?: string
          outcome: string
          prompt?: string | null
          response?: string | null
          user_id: string
        }
        Update: {
          activity?: string
          card_id?: string
          created_at?: string
          difficulty?: number
          direction?: string | null
          duration_ms?: number | null
          evaluator?: string
          feedback?: NonNullable<Json>
          id?: string
          outcome?: string
          prompt?: string | null
          response?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "vocabulary_practice_events_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      vocabulary_recommendation_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          recommendation_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          recommendation_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          recommendation_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "vocabulary_recommendation_events_recommendation_id_fkey"
            columns: ["recommendation_id"]
            isOneToOne: false
            referencedRelation: "vocabulary_recommendations"
            referencedColumns: ["id"]
          },
        ]
      }
      vocabulary_recommendations: {
        Row: {
          card_id: string | null
          created_at: string
          definition: string
          example: string | null
          example_translation: string | null
          french: string | null
          id: string
          ipa: string | null
          kind: string
          learned_at: string | null
          level: string | null
          normalized_word: string
          pos: string | null
          rank: number
          reason: string
          related_words: string[]
          saved_at: string | null
          score: number
          score_breakdown: NonNullable<Json>
          skipped_at: string | null
          speaking_usefulness: number
          status: string
          tags: string[]
          topics: string[]
          updated_at: string
          user_id: string
          utility: number
          word: string
        }
        ComputedFields: never
        Insert: {
          card_id?: string | null
          created_at?: string
          definition: string
          example?: string | null
          example_translation?: string | null
          french?: string | null
          id?: string
          ipa?: string | null
          kind?: string
          learned_at?: string | null
          level?: string | null
          normalized_word: string
          pos?: string | null
          rank?: number
          reason?: string
          related_words?: string[]
          saved_at?: string | null
          score?: number
          score_breakdown?: NonNullable<Json>
          skipped_at?: string | null
          speaking_usefulness?: number
          status?: string
          tags?: string[]
          topics?: string[]
          updated_at?: string
          user_id: string
          utility?: number
          word: string
        }
        Update: {
          card_id?: string | null
          created_at?: string
          definition?: string
          example?: string | null
          example_translation?: string | null
          french?: string | null
          id?: string
          ipa?: string | null
          kind?: string
          learned_at?: string | null
          level?: string | null
          normalized_word?: string
          pos?: string | null
          rank?: number
          reason?: string
          related_words?: string[]
          saved_at?: string | null
          score?: number
          score_breakdown?: NonNullable<Json>
          skipped_at?: string | null
          speaking_usefulness?: number
          status?: string
          tags?: string[]
          topics?: string[]
          updated_at?: string
          user_id?: string
          utility?: number
          word?: string
        }
        Relationships: [
          {
            foreignKeyName: "vocabulary_recommendations_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      vocabulary_usage_events: {
        Row: {
          card_id: string
          context: string | null
          id: string
          source: string
          used_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          card_id: string
          context?: string | null
          id?: string
          source?: string
          used_at?: string
          user_id: string
        }
        Update: {
          card_id?: string
          context?: string | null
          id?: string
          source?: string
          used_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "vocabulary_usage_events_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      ensure_journey_cells: { Args: { _user: string }; Returns: undefined }
      ensure_learner_profile: { Args: { _user: string }; Returns: undefined }
      recompute_journey_status: { Args: { _user: string }; Returns: undefined }
    }
    Enums: {
      cefr_level: "A1" | "A2" | "B1" | "B2" | "C1" | "C2"
      journey_situation:
        | "social"
        | "transactional"
        | "professional"
        | "emotional"
        | "narrative"
      journey_status: "locked" | "available" | "in_progress" | "mastered"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      cefr_level: ["A1", "A2", "B1", "B2", "C1", "C2"],
      journey_situation: [
        "social",
        "transactional",
        "professional",
        "emotional",
        "narrative",
      ],
      journey_status: ["locked", "available", "in_progress", "mastered"],
    },
  },
} as const
